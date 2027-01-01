import { Directive, ElementRef, HostListener, OnDestroy, effect, inject, input } from '@angular/core';

@Directive({
  selector: '[vsTooltip]',
})
export class VsTooltipDirective implements OnDestroy {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly text = input<string | null | undefined>(null, { alias: 'vsTooltip' });
  private popup: HTMLDivElement | null = null;

  constructor() {
    effect(() => {
      const val = this.text()?.trim() ?? '';
      if (val) this.host.nativeElement.setAttribute('title', val);
      else this.host.nativeElement.removeAttribute('title');
      if (!val) this.hide();
    });
  }

  @HostListener('mouseenter')
  @HostListener('focusin')
  show(): void {
    const val = this.text()?.trim();
    if (!val || typeof document === 'undefined') return;
    this.hide();
    const el = document.createElement('div');
    el.className = 'vs-tooltip-popup';
    el.setAttribute('role', 'tooltip');
    el.textContent = val;
    const container = this.host.nativeElement.closest('dialog') ?? document.body;
    container.appendChild(el);
    this.popup = el;

    const r = this.host.nativeElement.getBoundingClientRect();
    const pr = el.getBoundingClientRect();
    const pad = 8;
    let top = r.top - pr.height - 6;
    if (top < pad) top = r.bottom + 6;
    let left = r.left + r.width / 2 - pr.width / 2;
    left = Math.max(pad, Math.min(window.innerWidth - pr.width - pad, left));
    el.style.top = `${Math.round(top)}px`;
    el.style.left = `${Math.round(left)}px`;
  }

  @HostListener('mouseleave')
  @HostListener('blur')
  @HostListener('click')
  hide(): void {
    if (this.popup) {
      this.popup.remove();
      this.popup = null;
    }
  }

  ngOnDestroy(): void {
    this.hide();
  }
}
