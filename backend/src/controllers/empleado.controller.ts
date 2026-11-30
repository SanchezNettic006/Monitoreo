import { Response, NextFunction } from 'express';
import { EmpleadoService } from '@services/empleado.service';
import { Empleado } from '@entities/Empleado';
import { OperationalError } from '@middleware/errorHandler';
import { AuthRequest } from '@middleware/auth.middleware';

const empleadoService = new EmpleadoService();

export class EmpleadoController {
  // GET /api/empleados - Obtener todos los empleados (líder: solo los de su departamento)
  async obtenerTodos(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const empleados = await empleadoService.obtenerTodos(req.departamentoId);

      return res.status(200).json({
        mensaje: 'Empleados obtenidos exitosamente',
        data: empleados,
      });
    } catch (error) {
      next(error);
    }
  }

  // GET /api/empleados/:id - Obtener un empleado por ID (líder: solo si es de su departamento)
  async obtenerPorId(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { id } = req.params;
      const empleado = await empleadoService.obtenerEmpleado(parseInt(String(id)));

      if (req.departamentoId !== undefined && !req.departamentoId.includes(empleado.departamento_id)) {
        throw new OperationalError(403, 'No tienes permisos para ver empleados de otro departamento');
      }

      return res.status(200).json({
        mensaje: 'Empleado obtenido exitosamente',
        data: empleado,
      });
    } catch (error) {
      next(error);
    }
  }

  // PUT /api/empleados/:id/estado - Dar de baja / reactivar (líder: solo su departamento)
  async actualizarEstado(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { id } = req.params;
      const { estado } = req.body;

      if (estado !== 'activo' && estado !== 'inactivo') {
        throw new OperationalError(400, "El estado debe ser 'activo' o 'inactivo'");
      }

      const empleado = await empleadoService.obtenerEmpleado(parseInt(String(id)));
      if (req.departamentoId !== undefined && !req.departamentoId.includes(empleado.departamento_id)) {
        throw new OperationalError(403, 'No tienes permisos para modificar empleados de otro departamento');
      }

      const empleadoActualizado = await empleadoService.actualizarEmpleado(parseInt(String(id)), { estado });

      return res.status(200).json({
        mensaje: `Empleado ${estado === 'inactivo' ? 'dado de baja' : 'reactivado'} exitosamente`,
        data: empleadoActualizado,
      });
    } catch (error) {
      next(error);
    }
  }

  // POST /api/empleados - Crear nuevo empleado
  async crear(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const {
        nombre,
        apellido,
        cargo,
        telefono,
        departamento_id,
        email,
        password,
        rol,
        fecha_ingreso,
        dias_vacaciones_anuales,
        solo_tramites,
        trabaja_sabado,
        asistencia_automatica,
        vacaciones_saldo_base,
        vacaciones_saldo_base_fecha,
      } = req.body;

      // Validar campos requeridos
      if (!nombre || !apellido || !departamento_id || !email || !password) {
        throw new OperationalError(400, 'Nombre, apellido, departamento_id, email y password son requeridos');
      }

      if (password.length < 6) {
        throw new OperationalError(400, 'La contraseña debe tener al menos 6 caracteres');
      }

      const datosEmpleado: Partial<Empleado> = {
        nombre,
        apellido,
        cargo: cargo || null,
        telefono: telefono || null,
        departamento_id,
        fecha_ingreso: fecha_ingreso || undefined,
        dias_vacaciones_anuales: dias_vacaciones_anuales !== undefined ? parseInt(dias_vacaciones_anuales, 10) : undefined,
        solo_tramites: !!solo_tramites,
        trabaja_sabado: trabaja_sabado !== undefined ? !!trabaja_sabado : undefined,
        asistencia_automatica: !!asistencia_automatica,
        vacaciones_saldo_base: vacaciones_saldo_base !== undefined ? parseFloat(vacaciones_saldo_base) : undefined,
        vacaciones_saldo_base_fecha: vacaciones_saldo_base_fecha || undefined,
      };

      const resultado = await empleadoService.crearEmpleado(datosEmpleado, email, password, rol);

      return res.status(201).json({
        mensaje: 'Empleado creado exitosamente',
        data: resultado.empleado,
        credenciales: resultado.credenciales, // Email y password ingresados por el admin
      });
    } catch (error) {
      next(error);
    }
  }

  // PUT /api/empleados/:id - Actualizar empleado
  async actualizar(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { id } = req.params;
      const {
        nombre,
        apellido,
        cargo,
        telefono,
        departamento_id,
        rol,
        fecha_ingreso,
        dias_vacaciones_anuales,
        nuevaPassword,
        estado,
        solo_tramites,
        trabaja_sabado,
        asistencia_automatica,
        vacaciones_saldo_base,
        vacaciones_saldo_base_fecha,
      } = req.body;

      const datosActualizar: Partial<Empleado> = {};

      if (nombre) datosActualizar.nombre = nombre;
      if (apellido) datosActualizar.apellido = apellido;
      if (cargo !== undefined) datosActualizar.cargo = cargo;
      if (telefono !== undefined) datosActualizar.telefono = telefono;
      if (departamento_id) datosActualizar.departamento_id = departamento_id;
      if (fecha_ingreso !== undefined) datosActualizar.fecha_ingreso = fecha_ingreso || undefined;
      if (dias_vacaciones_anuales !== undefined) datosActualizar.dias_vacaciones_anuales = parseInt(dias_vacaciones_anuales, 10);
      if (solo_tramites !== undefined) datosActualizar.solo_tramites = !!solo_tramites;
      if (trabaja_sabado !== undefined) datosActualizar.trabaja_sabado = !!trabaja_sabado;
      if (asistencia_automatica !== undefined) datosActualizar.asistencia_automatica = !!asistencia_automatica;
      if (vacaciones_saldo_base !== undefined) datosActualizar.vacaciones_saldo_base = parseFloat(vacaciones_saldo_base);
      if (vacaciones_saldo_base_fecha !== undefined) datosActualizar.vacaciones_saldo_base_fecha = vacaciones_saldo_base_fecha || undefined;
      // 'Dar de baja' / reactivar: no borra su historial, solo lo excluye de
      // cumplimiento de reportes, alertas y saldos de vacaciones (ver EmpleadoService)
      if (estado === 'activo' || estado === 'inactivo') datosActualizar.estado = estado;

      const empleadoActualizado = await empleadoService.actualizarEmpleado(parseInt(String(id)), datosActualizar, rol, nuevaPassword);

      return res.status(200).json({
        mensaje: 'Empleado actualizado exitosamente',
        data: empleadoActualizado,
      });
    } catch (error) {
      next(error);
    }
  }

  // DELETE /api/empleados/:id - Eliminar empleado
  async eliminar(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { id } = req.params;
      
      await empleadoService.eliminarEmpleado(parseInt(String(id)));

      return res.status(200).json({
        mensaje: 'Empleado eliminado exitosamente',
        data: { id: parseInt(String(id)) },
      });
    } catch (error) {
      next(error);
    }
  }

  // PUT /api/empleados/:id/departamentos-extra - Departamentos adicionales que supervisa este líder
  async actualizarDepartamentosExtra(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { id } = req.params;
      const { departamentoIds } = req.body;

      if (!Array.isArray(departamentoIds)) {
        throw new OperationalError(400, 'departamentoIds debe ser un arreglo');
      }

      const resultado = await empleadoService.actualizarDepartamentosExtra(
        parseInt(String(id)),
        departamentoIds.map((d: any) => parseInt(String(d), 10)),
      );

      return res.status(200).json({
        mensaje: resultado.mensaje,
      });
    } catch (error) {
      next(error);
    }
  }

  // PUT /api/empleados/:id/calendario-extra - Departamentos cuyo calendario de
  // descansos puede gestionar este empleado, sin ser líder (ver EncargadoCalendario)
  async actualizarCalendarioExtra(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { id } = req.params;
      const { departamentoIds } = req.body;

      if (!Array.isArray(departamentoIds)) {
        throw new OperationalError(400, 'departamentoIds debe ser un arreglo');
      }

      const resultado = await empleadoService.actualizarCalendarioExtra(
        parseInt(String(id)),
        departamentoIds.map((d: any) => parseInt(String(d), 10)),
      );

      return res.status(200).json({
        mensaje: resultado.mensaje,
      });
    } catch (error) {
      next(error);
    }
  }

  // POST /api/empleados/:id/foto - Subir foto de perfil
  async subirFoto(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { id } = req.params;
      const file = req.file;

      if (!file) {
        throw new OperationalError(400, 'No se proporcionó archivo');
      }

      const rutaFoto = `/uploads/${file.filename}`;
      const empleadoActualizado = await empleadoService.actualizarFoto(parseInt(String(id)), rutaFoto);

      return res.status(200).json({
        mensaje: 'Foto de perfil actualizada exitosamente',
        data: empleadoActualizado,
      });
    } catch (error) {
      next(error);
    }
  }
}
