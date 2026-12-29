export function resolveInitialExportSource(
  projectIdParam: string | null,
  dayParam: string | null,
  tsParam: string | null,
): { mode: 'project' | 'day'; projectId: number | null; day: string | null; ts: number | null } {
  const pid = Number(projectIdParam);
  if (Number.isInteger(pid) && pid > 0) return { mode: 'project', projectId: pid, day: null, ts: null };
  const ts = Number(tsParam);
  return {
    mode: 'day',
    projectId: null,
    day: dayParam || null,
    ts: Number.isFinite(ts) && ts > 0 ? ts : null,
  };
}
