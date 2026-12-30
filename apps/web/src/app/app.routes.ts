import { inject } from '@angular/core';
import { Router, type CanActivateFn, type Routes } from '@angular/router';
import { AuthStore } from './core/auth.store';
import { ShellComponent } from './layout/shell.component';

const requireAuthGuard: CanActivateFn = () => {
  const auth = inject(AuthStore);
  const router = inject(Router);
  if (auth.isUnconfigured()) return router.createUrlTree(['/setup']);
  if (!auth.isAuthenticated()) return router.createUrlTree(['/login']);
  return true;
};

const setupOnlyGuard: CanActivateFn = () => {
  const auth = inject(AuthStore);
  const router = inject(Router);
  if (!auth.isUnconfigured()) return router.createUrlTree(['/dashboard']);
  return true;
};

export const routes: Routes = [
  {
    path: 'setup',
    canActivate: [setupOnlyGuard],
    loadComponent: () => import('./features/auth/setup.component').then((m) => m.SetupComponent),
  },
  {
    path: 'login',
    loadComponent: () => import('./features/auth/login.component').then((m) => m.LoginComponent),
  },
  {
    path: 's/:token',
    loadComponent: () => import('./features/shares/public-share.component').then((m) => m.PublicShareComponent),
  },
  {
    path: '',
    component: ShellComponent,
    canActivate: [requireAuthGuard],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
      {
        path: 'dashboard',
        loadComponent: () => import('./features/dashboard/dashboard.component').then((m) => m.DashboardComponent),
      },
      {
        path: 'archive',
        loadComponent: () => import('./features/archive/archive.component').then((m) => m.ArchiveComponent),
      },
      {
        path: 'journeys',
        loadComponent: () => import('./features/journeys/journeys.component').then((m) => m.JourneysComponent),
      },
      {
        path: 'editor',
        loadComponent: () => import('./features/editor/editor.component').then((m) => m.EditorComponent),
      },
      {
        path: 'exports',
        loadComponent: () => import('./features/exports/exports.component').then((m) => m.ExportsComponent),
      },
      {
        path: 'queue',
        loadComponent: () => import('./features/queue/queue.component').then((m) => m.QueueComponent),
      },
      {
        path: 'camera',
        loadComponent: () => import('./features/camera/camera.component').then((m) => m.CameraComponent),
      },
      {
        path: 'logs',
        loadComponent: () => import('./features/logs/logs.component').then((m) => m.LogsComponent),
      },
      {
        path: 'settings',
        loadComponent: () => import('./features/settings/settings.component').then((m) => m.SettingsComponent),
      },
    ],
  },
  { path: '**', redirectTo: '' },
];
