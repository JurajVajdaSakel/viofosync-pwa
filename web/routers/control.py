"""Camera control routes — read and (safely) adjust dashcam settings.

Backed by :mod:`viofosync_lib._control`, which decodes the camera's settings
against the vendor command map and enforces the destructive-command denylist
plus per-value validation. The camera address comes from the ``ADDRESS``
setting (same one the sync worker uses).

All blocking camera I/O runs in a threadpool so the event loop is never held.
Reads require a session; the single mutating route additionally requires CSRF.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from ..auth import require_csrf, require_session
from viofosync_lib import _control as control

router = APIRouter(prefix="/api/camera", tags=["camera"],
                   dependencies=[Depends(require_session)])


def _candidate_addresses(request: Request) -> list[str]:
    """Resolve ordered camera candidate addresses (active online address first,
    then primary/alternative fallback), or 409 if none configured."""
    snap = request.app.state.settings_provider.get()
    configured = [
        a.strip()
        for a in (getattr(snap, "address", None), getattr(snap, "address_fallback", None))
        if a and a.strip()
    ]
    # Deduplicate preserving order.
    deduped: list[str] = []
    for a in configured:
        if a not in deduped:
            deduped.append(a)
    if not deduped:
        raise HTTPException(
            status_code=409,
            detail="No camera ADDRESS configured (set it in Settings).")
    hub = getattr(request.app.state, "hub", None)
    last_state = getattr(hub, "last_state", {}) if hub is not None else {}
    active = last_state.get("dashcam_address")
    if last_state.get("dashcam_online") is True and active in deduped:
        deduped.remove(active)
        deduped.insert(0, active)
    return deduped


def _run(fn, addrs, *args):
    """Invoke a blocking control call, failing over across candidate addresses
    only on CameraUnreachable, and mapping control errors to HTTP."""
    candidates = [addrs] if isinstance(addrs, str) else list(addrs)
    last_unreachable: control.CameraUnreachable | None = None
    for addr in candidates:
        try:
            return fn(addr, *args)
        except control.GeofenceNoFix as e:
            raise HTTPException(status_code=422, detail=str(e)) from e
        except control.DestructiveCommandError as e:
            raise HTTPException(status_code=403, detail=str(e)) from e
        except control.ValidationError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        except control.CameraUnreachable as e:
            last_unreachable = e
            continue
        except control.ControlError as e:
            raise HTTPException(status_code=500, detail=str(e)) from e
    raise HTTPException(
        status_code=502,
        detail=f"Camera unreachable: {last_unreachable}") from last_unreachable


@router.get("/info")
async def get_info(request: Request) -> dict:
    """Firmware, free space, card status and lens/sensor count."""
    addrs = _candidate_addresses(request)
    return await run_in_threadpool(_run, control.read_info, addrs)


@router.get("/settings")
async def get_settings(request: Request) -> dict:
    """Live decoded settings (cmd=3014), labelled against the command map."""
    addrs = _candidate_addresses(request)
    return await run_in_threadpool(_run, control.read_settings, addrs)


@router.get("/settings/catalog")
async def get_catalog(request: Request) -> dict:
    """Safely-writable settings with their option lists and current values —
    the data the Camera UI renders its controls from."""
    addrs = _candidate_addresses(request)
    return await run_in_threadpool(_run, control.writable_catalog, addrs)


class _SetRequest(BaseModel):
    value: str | int


@router.post(
    "/settings/{key}",
    dependencies=[Depends(require_csrf)],
)
async def set_setting(key: str, body: _SetRequest, request: Request) -> dict:
    """Validate and apply one setting (``key`` = CMD_KEY or numeric cmd),
    then read back to verify. Destructive ids are refused with 403."""
    addrs = _candidate_addresses(request)
    return await run_in_threadpool(
        _run, control.set_setting, addrs, key, body.value)


# --------------------------------------------------------------------------- #
# Live GPS and the camera's own geofence zones
# --------------------------------------------------------------------------- #

def _refs(request: Request) -> list[tuple[float, float]]:
    """Saved locations, used to restore the hemisphere signs the camera
    drops from its coordinates."""
    snap = request.app.state.settings_provider.get()
    return [(p.lat, p.lon) for p in snap.locations]


def _with_model(addr, fn, *args):
    """Run a geofence call after detecting the model from the firmware."""
    model = control.detect_model(
        control._send(addr, control.CMD_SYSTEM_INFO).get("String"))
    return fn(addr, model, *args)


@router.get("/gps")
async def get_gps(request: Request) -> dict:
    """The camera's live GPS fix and satellite signal levels."""
    addrs = _candidate_addresses(request)
    return await run_in_threadpool(_run, control.read_gps, addrs, _refs(request))


@router.get("/geofence")
async def get_geofence(request: Request) -> dict:
    """The camera's geofence zones (enabled, centre, radius)."""
    addrs = _candidate_addresses(request)
    return await run_in_threadpool(
        _run, _with_model, addrs, control.read_geofence, _refs(request))


class _ZoneEnable(BaseModel):
    enabled: bool


class _ZoneCapture(BaseModel):
    radius_m: int = Field(ge=control.GEOFENCE_RADIUS_RANGE[0],
                          le=control.GEOFENCE_RADIUS_RANGE[1])


@router.post("/geofence/{zone}", dependencies=[Depends(require_csrf)])
async def set_geofence_zone(zone: int, body: _ZoneEnable,
                            request: Request) -> dict:
    """Enable or disable one zone (1-3). Returns every zone, read back."""
    addrs = _candidate_addresses(request)
    return await run_in_threadpool(
        _run, _with_model, addrs, control.set_geofence_zone, zone,
        body.enabled, _refs(request))


@router.post("/geofence/{zone}/capture", dependencies=[Depends(require_csrf)])
async def capture_geofence_zone(zone: int, body: _ZoneCapture,
                                request: Request) -> dict:
    """Centre a zone (1-3) on where the camera is now, with this radius.
    422 if the camera has no GPS fix."""
    addrs = _candidate_addresses(request)
    return await run_in_threadpool(
        _run, _with_model, addrs, control.capture_geofence_zone, zone,
        body.radius_m, _refs(request))
