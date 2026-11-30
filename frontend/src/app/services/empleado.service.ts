import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

export interface Empleado {
  id: number;
  nombre: string;
  apellido: string;
  cargo?: string;
  telefono?: string;
  foto_perfil?: string;
  estado?: string;
  fecha_ingreso?: string;
  dias_vacaciones_anuales?: number;
  /** true si marca entrada/salida en un reloj biométrico físico, no por esta app (solo usa Trámites) */
  solo_tramites?: boolean;
  /** false para quien no trabaja sábados (líderes/admin): el sábado no cuenta al pedir vacaciones/permisos */
  trabaja_sabado?: boolean;
  /** true: si no marca asistencia, el sistema le crea el registro del día automáticamente (para que nunca le salga falta) */
  asistencia_automatica?: boolean;
  usuario_id: number;
  departamento_id: number;
  usuario?: {
    id: number;
    email: string;
    rol: string;
  };
  departamento?: {
    id: number;
    nombre: string;
    descripcion: string;
  };
  /** Solo presente cuando el empleado es líder: departamentos que supervisa además del suyo */
  departamentosExtra?: { id: number; nombre: string }[];
  /** Departamentos cuyo calendario de descansos puede gestionar, sin ser líder de nada más */
  departamentosCalendario?: { id: number; nombre: string }[];
}

export interface EmpleadoResponse {
  mensaje: string;
  data: Empleado | Empleado[];
  credenciales?: {
    email: string;
    password: string;
  };
}

@Injectable({
  providedIn: 'root'
})
export class EmpleadoService {
  private apiUrl = `${environment.apiUrl}/empleados`;

  constructor(private http: HttpClient) {}

  /**
   * Obtener todos los empleados
   */
  obtenerTodos(): Observable<EmpleadoResponse> {
    return this.http.get<EmpleadoResponse>(this.apiUrl);
  }

  /**
   * Obtener un empleado por ID
   */
  obtenerPorId(id: number): Observable<EmpleadoResponse> {
    return this.http.get<EmpleadoResponse>(`${this.apiUrl}/${id}`);
  }

  /**
   * Crear un nuevo empleado
   */
  crear(datos: Partial<Empleado>): Observable<EmpleadoResponse> {
    return this.http.post<EmpleadoResponse>(this.apiUrl, datos);
  }

  /**
   * Actualizar un empleado
   */
  actualizar(id: number, datos: Partial<Empleado>): Observable<EmpleadoResponse> {
    return this.http.put<EmpleadoResponse>(`${this.apiUrl}/${id}`, datos);
  }

  /**
   * Eliminar un empleado
   */
  eliminar(id: number): Observable<EmpleadoResponse> {
    return this.http.delete<EmpleadoResponse>(`${this.apiUrl}/${id}`);
  }

  /**
   * Dar de baja / reactivar (admin: cualquiera; líder: solo su departamento)
   */
  actualizarEstado(id: number, estado: 'activo' | 'inactivo'): Observable<EmpleadoResponse> {
    return this.http.put<EmpleadoResponse>(`${this.apiUrl}/${id}/estado`, { estado });
  }

  /**
   * Reemplaza el conjunto de departamentos adicionales que supervisa un líder
   * (ej. el líder de Troncal que también supervisa Vehículos)
   */
  actualizarDepartamentosExtra(id: number, departamentoIds: number[]): Observable<{ mensaje: string }> {
    return this.http.put<{ mensaje: string }>(`${this.apiUrl}/${id}/departamentos-extra`, { departamentoIds });
  }

  /**
   * Reemplaza el conjunto de departamentos cuyo calendario de descansos puede
   * gestionar este empleado, sin ser líder de nada más (ver EncargadoCalendario)
   */
  actualizarCalendarioExtra(id: number, departamentoIds: number[]): Observable<{ mensaje: string }> {
    return this.http.put<{ mensaje: string }>(`${this.apiUrl}/${id}/calendario-extra`, { departamentoIds });
  }

  /**
   * Subir foto de perfil
   */
  subirFoto(id: number, archivo: File): Observable<EmpleadoResponse> {
    const formData = new FormData();
    formData.append('foto', archivo);
    return this.http.post<EmpleadoResponse>(`${this.apiUrl}/${id}/foto`, formData);
  }
}
