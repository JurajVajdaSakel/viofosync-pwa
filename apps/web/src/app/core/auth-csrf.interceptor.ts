import { HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, from, switchMap, throwError } from 'rxjs';
import { AuthStore } from './auth.store';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export const authCsrfInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthStore);
  const isMutation = MUTATING.has(req.method.toUpperCase());
  const isExempt =
    req.url.startsWith('/api/auth/login') ||
    req.url.startsWith('/api/setup/') ||
    req.url === '/setup';

  let outgoing = req.clone({ withCredentials: true });
  const token = auth.csrfToken();
  if (isMutation && !isExempt && token && !outgoing.headers.has('X-CSRF-Token')) {
    outgoing = outgoing.clone({ setHeaders: { 'X-CSRF-Token': token } });
  }

  return next(outgoing).pipe(
    catchError((err: unknown) => {
      if (
        err instanceof HttpErrorResponse &&
        err.status === 403 &&
        isMutation &&
        !isExempt &&
        !req.headers.has('X-CSRF-Retry')
      ) {
        return from(auth.refreshCsrf()).pipe(
          switchMap((fresh) =>
            next(
              req.clone({
                withCredentials: true,
                setHeaders: {
                  'X-CSRF-Token': fresh,
                  'X-CSRF-Retry': '1',
                },
              }),
            ),
          ),
          catchError(() => throwError(() => err)),
        );
      }
      return throwError(() => err);
    }),
  );
};
