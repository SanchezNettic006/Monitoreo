import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { environment } from '../../environments/environment';

export interface LoginRequest {
  email: string;
  password_hash: string;
}

export interface LoginResponse {
  token: string;
  usuario: Usuario;
}

export interface Usuario {
  id: number;
  email: string;
  username?: string;
  rol: string;
  foto_perfil?: string;
  nombre?: string;
  apellido?: string;
  cargo?: string;
  telefono?: string;
  departamento?: string;
  /** false solo en departamentos que no trabajan con tickets/NET (ej. Vehículos y Taller) */
  usaTicketHorasExtra?: boolean;
  /** true si marca entrada/salida en un reloj biométrico físico, no por esta app (solo usa Trámites) */
  solo_tramites?: boolean;
  /** true si tiene acceso puntual al calendario de descansos de uno o más departamentos, sin ser líder */
  tieneCalendarioExtra?: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  private apiUrl = `${environment.apiUrl}/auth`;

  // Único correo autorizado para crear/editar/eliminar empleados y usuarios
  // (debe coincidir con config.seguridad.superAdminEmail en el backend, que
  // es quien de verdad hace cumplir esta restricción; esto solo oculta los
  // botones para el resto de administradores).
  private readonly SUPER_ADMIN_EMAIL = 'evelynpereznettic@gmail.com';
  private currentUserSubject = new BehaviorSubject<Usuario | null>(this.getUserFromStorage());
  public currentUser$ = this.currentUserSubject.asObservable();

  constructor(private http: HttpClient) {}

  login(email: string, password_hash: string): Observable<LoginResponse> {
    return this.http.post<LoginResponse>(`${this.apiUrl}/login`, {
      email,
      password_hash
    }).pipe(
      tap(response => {
        localStorage.setItem('token', response.token);
        localStorage.setItem('usuario', JSON.stringify(response.usuario));
        this.currentUserSubject.next(response.usuario);
      })
    );
  }

  logout(): void {
    localStorage.removeItem('token');
    localStorage.removeItem('usuario');
    this.currentUserSubject.next(null);
  }

  getToken(): string | null {
    return localStorage.getItem('token');
  }

  isAuthenticated(): boolean {
    return !!this.getToken();
  }

  private getUserFromStorage(): Usuario | null {
    try {
      const user = localStorage.getItem('usuario');
      return user && user !== 'undefined' ? JSON.parse(user) : null;
    } catch (error) {
      console.error('Error parsing user from storage:', error);
      localStorage.removeItem('usuario');
      return null;
    }
  }

  getCurrentUser(): Usuario | null {
    return this.currentUserSubject.value;
  }

  esAdmin(): boolean {
    return this.currentUserSubject.value?.rol === 'admin';
  }

  esLider(): boolean {
    return this.currentUserSubject.value?.rol === 'lider';
  }

  /** Único admin autorizado a crear/editar/eliminar empleados y usuarios */
  esSuperAdmin(): boolean {
    return this.esAdmin() && (this.currentUserSubject.value?.email || '').toLowerCase() === this.SUPER_ADMIN_EMAIL;
  }

  /** Marca entrada/salida en un reloj biométrico físico, no por esta app: solo usa Trámites */
  esSoloTramites(): boolean {
    return !!this.currentUserSubject.value?.solo_tramites;
  }

  /** Acceso puntual al calendario de descansos de uno o más departamentos, sin ser líder */
  tieneCalendarioExtra(): boolean {
    return !!this.currentUserSubject.value?.tieneCalendarioExtra;
  }

  /**
   * Actualiza la foto de perfil del usuario logueado en memoria y localStorage
   */
  actualizarFotoPerfil(fotoUrl: string): void {
    const usuarioActual = this.currentUserSubject.value;
    if (!usuarioActual) return;

    const usuarioActualizado = { ...usuarioActual, foto_perfil: fotoUrl };
    localStorage.setItem('usuario', JSON.stringify(usuarioActualizado));
    this.currentUserSubject.next(usuarioActualizado);
  }

  /**
   * Sube una foto nueva como foto de perfil propia (funciona sin tener Empleado, ej. admin)
   */
  subirFotoPropia(archivo: File): Observable<{ mensaje: string; data: Usuario }> {
    const formData = new FormData();
    formData.append('foto', archivo);
    return this.http.post<{ mensaje: string; data: Usuario }>(`${this.apiUrl}/perfil/foto`, formData).pipe(
      tap((response) => this.actualizarFotoPerfil(response.data.foto_perfil || '')),
    );
  }

  /**
   * Obtiene el perfil completo (nombre, cargo, departamento, etc.) del usuario logueado
   */
  obtenerPerfil(): Observable<{ data: Usuario }> {
    return this.http.get<{ data: Usuario }>(`${this.apiUrl}/perfil`);
  }

  /** Solicita el correo con el enlace para crear/restablecer la contraseña */
  olvidePassword(email: string): Observable<{ mensaje: string }> {
    return this.http.post<{ mensaje: string }>(`${this.apiUrl}/olvide-password`, { email });
  }

  /** Establece la nueva contraseña usando el token recibido por correo */
  restablecerPassword(token: string, password: string): Observable<{ mensaje: string }> {
    return this.http.post<{ mensaje: string }>(`${this.apiUrl}/restablecer-password`, { token, password });
  }
}
