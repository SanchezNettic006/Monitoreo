import { inject } from '@angular/core';
import { Router, CanActivateFn } from '@angular/router';
import { AuthService } from '../services/auth.service';

/**
 * Permite el acceso a administradores, líderes, y a un empleado normal con
 * acceso puntual al calendario de descansos de uno o más departamentos
 * (sin ser líder de nada más). Solo para /mi-equipo-calendario.
 */
export const adminOLiderOCalendarioExtraGuard: CanActivateFn = () => {
  const authService = inject(AuthService);
  const router = inject(Router);

  if (
    authService.isAuthenticated() &&
    (authService.esAdmin() || authService.esLider() || authService.tieneCalendarioExtra())
  ) {
    return true;
  }

  console.warn('🔴 Acceso restringido. Redirigiendo...');
  router.navigate(['/dashboard']);
  return false;
};
