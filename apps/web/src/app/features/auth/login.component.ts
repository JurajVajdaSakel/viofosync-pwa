import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { MessageModule } from 'primeng/message';
import { PasswordModule } from 'primeng/password';
import { AuthStore } from '../../core/auth.store';

@Component({
  selector: 'vs-login',
  imports: [FormsModule, ButtonModule, PasswordModule, MessageModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="min-h-dvh flex items-center justify-center p-4 bg-[var(--vs-bg)]">
      <div class="vs-card w-full max-w-sm p-6 flex flex-col gap-5 shadow-lg">
        <div class="flex items-center gap-3">
          <img src="icons/icon.svg" alt="ViofoSync" class="h-10 w-10" />
          <div>
            <h1 class="text-xl font-semibold leading-tight">ViofoSync</h1>
            <p class="text-xs text-[var(--vs-muted)]">Sign in to manage recordings and dashcam sync</p>
          </div>
        </div>

        @if (error()) {
          <p-message severity="error">{{ error() }}</p-message>
        }

        <form (ngSubmit)="submit()" class="flex flex-col gap-4">
          <div class="flex flex-col gap-1.5">
            <label for="login-pw" class="text-sm font-medium">Password</label>
            <p-password
              inputId="login-pw"
              [(ngModel)]="password"
              name="password"
              [feedback]="false"
              [toggleMask]="true"
              fluid
              autocomplete="current-password"
              placeholder="Enter password"
            />
          </div>
          <p-button type="submit" label="Sign In" icon="pi pi-sign-in" [loading]="busy()" fluid />
        </form>
      </div>
    </div>
  `,
})
export class LoginComponent {
  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);

  password = '';
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  async submit(): Promise<void> {
    if (!this.password) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.auth.login(this.password);
      await this.router.navigate(['/queue']);
    } catch (err: unknown) {
      const msg =
        (err as { error?: { message?: string } })?.error?.message ?? 'Invalid password or rate limit reached';
      this.error.set(msg);
    } finally {
      this.busy.set(false);
    }
  }
}
