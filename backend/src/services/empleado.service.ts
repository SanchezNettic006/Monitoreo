import { In } from 'typeorm';
import { AppDataSource } from '@config/database';
import { Empleado } from '@entities/Empleado';
import { Usuario } from '@entities/Usuario';
import { RecordAsistencia } from '@entities/RecordAsistencia';
import { LiderDepartamentoExtra } from '@entities/LiderDepartamentoExtra';
import { EncargadoCalendario } from '@entities/EncargadoCalendario';
import { OperationalError } from '@middleware/errorHandler';
import { generarUsernameUnico, hashPassword } from '@utils/credenciales';
import { hoyLocal } from '@utils/fecha.utils';
import { config } from '@config/env';

export class EmpleadoService {
  private empleadoRepository = AppDataSource.getRepository(Empleado);
  private usuarioRepository = AppDataSource.getRepository(Usuario);
  private recordRepository = AppDataSource.getRepository(RecordAsistencia);
  private liderDeptoExtraRepository = AppDataSource.getRepository(LiderDepartamentoExtra);
  private encargadoCalendarioRepository = AppDataSource.getRepository(EncargadoCalendario);

  async obtenerEmpleado(id: number) {
    const empleado: any = await this.empleadoRepository.findOne({
      where: { id },
      relations: ['usuario', 'departamento', 'records'],
    });

    if (!empleado) {
      throw new OperationalError(404, 'Empleado no encontrado');
    }

    // Si es líder, incluir los departamentos adicionales que supervisa (además
    // del suyo propio), para que el formulario de edición los pueda mostrar
    if (empleado.usuario?.rol === 'lider') {
      const extras = await this.liderDeptoExtraRepository.find({
        where: { usuario_id: empleado.usuario_id },
        relations: ['departamento'],
      });
      empleado.departamentosExtra = extras.map((e) => ({ id: e.departamento_id, nombre: e.departamento?.nombre }));
    }

    // Departamentos de calendario asignados puntualmente (sin ser líder), para
    // que el formulario de edición los pueda mostrar a cualquier empleado
    const calendarioExtra = await this.encargadoCalendarioRepository.find({
      where: { usuario_id: empleado.usuario_id },
      relations: ['departamento'],
    });
    empleado.departamentosCalendario = calendarioExtra.map((e) => ({ id: e.departamento_id, nombre: e.departamento?.nombre }));

    return empleado;
  }

  /** Reemplaza por completo el conjunto de departamentos adicionales que supervisa un líder */
  async actualizarDepartamentosExtra(empleadoId: number, departamentoIds: number[]) {
    const empleado = await this.empleadoRepository.findOne({ where: { id: empleadoId } });
    if (!empleado) {
      throw new OperationalError(404, 'Empleado no encontrado');
    }

    await this.liderDeptoExtraRepository.delete({ usuario_id: empleado.usuario_id });

    const nuevos = departamentoIds
      .filter((id) => id !== empleado.departamento_id) // el propio no cuenta como "extra"
      .map((departamento_id) => this.liderDeptoExtraRepository.create({ usuario_id: empleado.usuario_id, departamento_id }));

    if (nuevos.length) {
      await this.liderDeptoExtraRepository.save(nuevos);
    }

    return { mensaje: '✅ Departamentos adicionales actualizados' };
  }

  /**
   * Reemplaza por completo el conjunto de departamentos cuyo calendario de
   * descansos puede gestionar este empleado, sin que eso lo haga líder de
   * nada más (ver EncargadoCalendario).
   */
  async actualizarCalendarioExtra(empleadoId: number, departamentoIds: number[]) {
    const empleado = await this.empleadoRepository.findOne({ where: { id: empleadoId } });
    if (!empleado) {
      throw new OperationalError(404, 'Empleado no encontrado');
    }

    await this.encargadoCalendarioRepository.delete({ usuario_id: empleado.usuario_id });

    const nuevos = departamentoIds.map((departamento_id) =>
      this.encargadoCalendarioRepository.create({ usuario_id: empleado.usuario_id, departamento_id }),
    );

    if (nuevos.length) {
      await this.encargadoCalendarioRepository.save(nuevos);
    }

    return { mensaje: '✅ Departamentos de calendario actualizados' };
  }

  async obtenerTodos(departamentoId?: number[]) {
    const empleados: any[] = await this.empleadoRepository.find({
      where: departamentoId !== undefined ? { departamento_id: In(departamentoId) } : {},
      relations: ['usuario', 'departamento'],
    });

    // Departamentos adicionales de los líderes de la lista, en una sola consulta
    // (evita N+1) para que la columna "Departamento" pueda mostrar "Troncal/Vehículos"
    const usuarioIdsLideres = empleados.filter((e) => e.usuario?.rol === 'lider').map((e) => e.usuario_id);
    if (usuarioIdsLideres.length) {
      const extras = await this.liderDeptoExtraRepository.find({
        where: { usuario_id: In(usuarioIdsLideres) },
        relations: ['departamento'],
      });
      const extrasPorUsuario = new Map<number, { id: number; nombre?: string }[]>();
      for (const e of extras) {
        const lista = extrasPorUsuario.get(e.usuario_id) || [];
        lista.push({ id: e.departamento_id, nombre: e.departamento?.nombre });
        extrasPorUsuario.set(e.usuario_id, lista);
      }
      for (const empleado of empleados) {
        if (extrasPorUsuario.has(empleado.usuario_id)) {
          empleado.departamentosExtra = extrasPorUsuario.get(empleado.usuario_id);
        }
      }
    }

    return empleados;
  }

  async crearEmpleado(datos: Partial<Empleado>, email: string, password: string, rol: string = 'empleado') {
    // Solo se permite asignar estos roles desde este formulario; 'admin' se otorga aparte
    const rolValido = rol === 'lider' ? 'lider' : 'empleado';

    // asistencia_automatica solo se puede activar en una única cuenta puntual
    if (datos.asistencia_automatica && email.toLowerCase() !== config.seguridad.correoAsistenciaAutomatica) {
      datos = { ...datos, asistencia_automatica: false };
    }

    // Generar username automáticamente (no visible para el admin)
    const username = await generarUsernameUnico(datos.nombre || '', datos.apellido || '');
    const passwordHasheado = await hashPassword(password);

    // Verificar que el email no existe
    const usuarioExistente = await this.usuarioRepository.findOne({
      where: { email },
    });

    if (usuarioExistente) {
      throw new OperationalError(400, `El email ${email} ya está registrado`);
    }

    // Usuario + Empleado se crean en una sola transacción: si la creación del
    // empleado falla (ej. departamento inválido), el usuario recién creado se
    // revierte también, en vez de quedar una cuenta huérfana sin empleado.
    const empleadoGuardado = await AppDataSource.transaction(async (manager) => {
      const nuevoUsuario = manager.create(Usuario, {
        username,
        email,
        password_hash: passwordHasheado,
        rol: rolValido,
      });

      const usuarioGuardado = await manager.save(nuevoUsuario);

      const datosEmpleado = {
        ...datos,
        usuario_id: usuarioGuardado.id,
      };

      const nuevoEmpleado = manager.create(Empleado, datosEmpleado);
      return manager.save(nuevoEmpleado);
    });

    // Retornar empleado con las credenciales ingresadas por el admin
    return {
      empleado: empleadoGuardado,
      credenciales: {
        email,
        password,
      },
    };
  }

  async actualizarEmpleado(id: number, datos: Partial<Empleado>, rol?: string, nuevaPassword?: string) {
    const empleado = await this.empleadoRepository.findOne({
      where: { id },
      relations: ['usuario'],
    });

    if (!empleado) {
      throw new OperationalError(404, 'Empleado no encontrado');
    }

    // asistencia_automatica solo se puede activar en una única cuenta puntual,
    // sin importar qué admin esté editando ni qué venga en el body
    if (datos.asistencia_automatica !== undefined) {
      const esCuentaPermitida = empleado.usuario?.email?.toLowerCase() === config.seguridad.correoAsistenciaAutomatica;
      if (!esCuentaPermitida) {
        datos = { ...datos, asistencia_automatica: false };
      }
    }

    Object.assign(empleado, datos);
    const empleadoActualizado = await this.empleadoRepository.save(empleado);

    if (rol !== undefined) {
      // Solo se permite asignar estos roles desde este formulario; 'admin' se otorga aparte
      const rolValido = rol === 'lider' ? 'lider' : 'empleado';
      await this.usuarioRepository.update({ id: empleado.usuario_id }, { rol: rolValido });
    }

    // Cambio de contraseña: esta ruta ya es exclusiva de admin (ver empleados.routes.ts)
    if (nuevaPassword?.trim()) {
      if (nuevaPassword.trim().length < 6) {
        throw new OperationalError(400, 'La nueva contraseña debe tener al menos 6 caracteres');
      }
      const passwordHasheado = await hashPassword(nuevaPassword.trim());
      await this.usuarioRepository.update({ id: empleado.usuario_id }, { password_hash: passwordHasheado });
    }

    return empleadoActualizado;
  }

  async eliminarEmpleado(id: number) {
    const empleado = await this.obtenerEmpleado(id);
    return await this.empleadoRepository.remove(empleado);
  }

  async obtenerResumenEmpleado(id: number) {
    const empleado = await this.obtenerEmpleado(id);

    const recordHoy = await this.recordRepository.findOne({
      where: {
        empleado: { id },
        fecha: hoyLocal(),
      },
      relations: ['fotos', 'comentarios'],
    });

    return {
      empleado,
      recordHoy,
      jornada_activa: recordHoy && !recordHoy.hora_salida,
    };
  }

  async actualizarFoto(id: number, rutaFoto: string) {
    const empleado = await this.empleadoRepository.findOne({
      where: { id },
    });

    if (!empleado) {
      throw new OperationalError(404, 'Empleado no encontrado');
    }

    empleado.foto_perfil = rutaFoto;
    return await this.empleadoRepository.save(empleado);
  }
}

