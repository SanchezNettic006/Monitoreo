import { Between, In } from 'typeorm';
import { AppDataSource } from '@config/database';
import { SolicitudTramite, TipoTramite, EstadoSolicitud } from '@entities/SolicitudTramite';
import { SolicitudHistorial } from '@entities/SolicitudHistorial';
import { NotificacionEmail } from '@entities/NotificacionEmail';
import { Empleado } from '@entities/Empleado';
import { LiderDepartamentoExtra } from '@entities/LiderDepartamentoExtra';
import { DiaCalendario } from '@entities/DiaCalendario';
import { emailTemplates } from '@utils/emailTemplates';
import { config } from '@config/env';
import { OperationalError } from '@middleware/errorHandler';
import { telegramService } from '@services/telegram.service';
import { contarDiasVacaciones, hoyLocal, formatFechaLocal } from '@utils/fecha.utils';

interface CrearSolicitudDTO {
  empleado_id: number;
  tipo: TipoTramite;
  fecha_inicio: string;
  fecha_fin?: string;
  dias_solicitados?: number;
  motivo?: string;
  descripcion?: string;
  url_foto?: string;
}

interface CambiarEstadoDTO {
  solicitud_id: number;
  estado_nuevo: EstadoSolicitud;
  comentario?: string;
  usuario_id?: number;
  observacion_admin?: string;
}

export class SolicitudService {
  private solicitudRepository = AppDataSource.getRepository(SolicitudTramite);
  private historialRepository = AppDataSource.getRepository(SolicitudHistorial);
  private notificacionRepository = AppDataSource.getRepository(NotificacionEmail);
  private empleadoRepository = AppDataSource.getRepository(Empleado);
  private liderDepartamentoExtraRepository = AppDataSource.getRepository(LiderDepartamentoExtra);
  private diaCalendarioRepository = AppDataSource.getRepository(DiaCalendario);

  /**
   * Días que corresponde descontar por un rango de fechas, para cualquier
   * tipo de trámite (vacaciones, permiso, cita médica, etc.), según la regla
   * de la empresa (domingo no cuenta, asueto/feriado del calendario tampoco
   * cuenta, un "medio día" del calendario cuenta 0.5 sin importar el día de
   * la semana; el sábado cuenta día completo salvo para quien tiene
   * trabaja_sabado=false, para quien no cuenta). Se usa tanto para calcular
   * en vivo mientras el empleado elige fechas, como para fijar el valor real
   * al crear la solicitud — nunca se confía en un número escrito a mano.
   */
  async calcularDiasSolicitud(empleadoId: number, fechaInicio: string, fechaFin: string): Promise<number> {
    const [diasEspeciales, empleado] = await Promise.all([
      this.diaCalendarioRepository.find({
        where: { fecha: Between(fechaInicio, fechaFin) },
        relations: ['empleadosExceptuados'],
      }),
      this.empleadoRepository.findOne({ where: { id: empleadoId } }),
    ]);

    const noExceptuado = (d: DiaCalendario) => !d.empleadosExceptuados?.some((e) => e.id === empleadoId);
    const fechasFeriado = new Set(
      diasEspeciales.filter((d) => d.tipo !== 'medio_dia' && noExceptuado(d)).map((d) => d.fecha),
    );
    const fechasMedioDia = new Set(
      diasEspeciales.filter((d) => d.tipo === 'medio_dia' && noExceptuado(d)).map((d) => d.fecha),
    );

    return contarDiasVacaciones(
      fechaInicio,
      fechaFin,
      fechasFeriado,
      fechasMedioDia,
      empleado?.trabaja_sabado ?? true,
    );
  }

  /**
   * Crear nueva solicitud de trámite a partir del usuario logueado
   * (datos.empleado_id llega como el id del Usuario del JWT, no del Empleado)
   */
  async crearSolicitudDesdeUsuario(
    usuarioId: number,
    datos: Omit<CrearSolicitudDTO, 'empleado_id'>,
  ): Promise<SolicitudTramite> {
    const empleado = await this.empleadoRepository.findOne({ where: { usuario_id: usuarioId } });
    if (!empleado) {
      throw new Error('Empleado no encontrado para este usuario');
    }
    return this.crearSolicitud({ ...datos, empleado_id: empleado.id });
  }

  /**
   * Crear nueva solicitud de trámite
   */
  async crearSolicitud(datos: CrearSolicitudDTO): Promise<SolicitudTramite> {
    try {
      // Verificar que el empleado existe
      const empleado = await this.empleadoRepository.findOne({
        where: { id: datos.empleado_id },
        relations: ['usuario', 'departamento'],
      });

      if (!empleado) {
        throw new Error('Empleado no encontrado');
      }

      // Los días nunca se confían del cliente: se calculan aquí mismo a
      // partir del rango de fechas, para cualquier tipo de trámite, así
      // nunca quedan descuadrados con las fechas elegidas (ver
      // calcularDiasSolicitud).
      const diasSolicitados = datos.fecha_fin
        ? await this.calcularDiasSolicitud(datos.empleado_id, datos.fecha_inicio, datos.fecha_fin)
        : datos.dias_solicitados || 0;

      // Crear solicitud
      const solicitud = this.solicitudRepository.create({
        empleado_id: datos.empleado_id,
        tipo: datos.tipo,
        fecha_inicio: datos.fecha_inicio,
        fecha_fin: datos.fecha_fin,
        dias_solicitados: diasSolicitados,
        motivo: datos.motivo,
        descripcion: datos.descripcion,
        url_foto: datos.url_foto,
        estado: 'pendiente',
      });

      const solicitudGuardada = await this.solicitudRepository.save(solicitud);

      // Crear registro de historial
      const historial = new SolicitudHistorial();
      historial.solicitud_id = solicitudGuardada.id;
      historial.estado_anterior = null as any;
      historial.estado_nuevo = 'pendiente';
      historial.comentario = 'Solicitud creada';

      await this.historialRepository.save(historial);

      // Crear notificación para el encargado/admin
      await this.crearNotificacionSolicitudCreada(
        solicitudGuardada,
        empleado,
      );

      console.log('Solicitud creada:', solicitudGuardada.id);
      return solicitudGuardada;
    } catch (error) {
      console.error('Error al crear solicitud:', error);
      throw error;
    }
  }

  /**
   * Cambiar estado de una solicitud
   * @param departamentoIdRestringido Si viene definido (líder), la solicitud debe
   * pertenecer a ese departamento; si no, se rechaza con 403.
   */
  async cambiarEstado(
    datos: CambiarEstadoDTO,
    departamentoIdRestringido?: number[],
  ): Promise<SolicitudTramite> {
    try {
      const solicitud = await this.solicitudRepository.findOne({
        where: { id: datos.solicitud_id },
        relations: ['empleado'],
      });

      if (!solicitud) {
        throw new Error('Solicitud no encontrada');
      }

      if (
        departamentoIdRestringido !== undefined &&
        !departamentoIdRestringido.includes(solicitud.empleado?.departamento_id!)
      ) {
        throw new OperationalError(403, 'No tienes permisos para gestionar solicitudes de otro departamento');
      }

      const estadoAnterior = solicitud.estado;

      // Actualizar solicitud
      solicitud.estado = datos.estado_nuevo;
      solicitud.observacion_admin = datos.observacion_admin;
      solicitud.aprobador_id = datos.usuario_id;
      solicitud.updated_at = new Date();

      const solicitudActualizada = await this.solicitudRepository.save(solicitud);

      // Guardar historial
      const historial = new SolicitudHistorial();
      historial.solicitud_id = solicitudActualizada.id;
      historial.estado_anterior = estadoAnterior;
      historial.estado_nuevo = datos.estado_nuevo;
      historial.comentario = datos.comentario;
      historial.usuario_id = datos.usuario_id;

      await this.historialRepository.save(historial);

      // Crear notificación al empleado
      await this.crearNotificacionCambioEstado(
        solicitudActualizada,
        estadoAnterior,
        datos.estado_nuevo,
      );

      console.log('Solicitud actualizada:', solicitudActualizada.id);
      return solicitudActualizada;
    } catch (error) {
      console.error('Error al cambiar estado:', error);
      throw error;
    }
  }

  /**
   * Reprogramar una solicitud YA APROBADA a una nueva fecha (ej. una vacación
   * que se aprobó para el día 5 pero, por una emergencia, se corre al día 8).
   * No crea una solicitud nueva ni pasa por "pendiente" de nuevo: mantiene el
   * mismo registro (y su historial), solo le cambia la fecha.
   */
  async reprogramarSolicitud(
    solicitudId: number,
    nuevaFechaInicio: string,
    nuevaFechaFin: string | undefined,
    motivo: string | undefined,
    usuarioId?: number,
    departamentoIdRestringido?: number[],
  ): Promise<SolicitudTramite> {
    try {
      const solicitud = await this.solicitudRepository.findOne({
        where: { id: solicitudId },
        relations: ['empleado', 'empleado.usuario', 'empleado.departamento'],
      });

      if (!solicitud) {
        throw new OperationalError(404, 'Solicitud no encontrada');
      }

      if (
        departamentoIdRestringido !== undefined &&
        !departamentoIdRestringido.includes(solicitud.empleado?.departamento_id!)
      ) {
        throw new OperationalError(403, 'No tienes permisos para reprogramar solicitudes de otro departamento');
      }

      if (solicitud.estado !== 'aprobada') {
        throw new OperationalError(400, 'Solo se pueden reprogramar solicitudes ya aprobadas');
      }

      if (!nuevaFechaInicio) {
        throw new OperationalError(400, 'Falta la nueva fecha de inicio');
      }

      const fechaAnteriorInicio = solicitud.fecha_inicio;
      const fechaAnteriorFin = solicitud.fecha_fin || null;

      solicitud.fecha_inicio = nuevaFechaInicio;
      solicitud.fecha_fin = nuevaFechaFin || undefined;
      solicitud.updated_at = new Date();

      const solicitudActualizada = await this.solicitudRepository.save(solicitud);

      // Historial: no cambia el estado real (sigue 'aprobada'), solo se deja
      // constancia del movimiento de fecha para auditoría.
      const historial = new SolicitudHistorial();
      historial.solicitud_id = solicitudActualizada.id;
      historial.estado_anterior = 'aprobada';
      historial.estado_nuevo = 'reprogramada';
      historial.comentario =
        `Fecha movida de ${fechaAnteriorInicio}${fechaAnteriorFin ? ' - ' + fechaAnteriorFin : ''} a ` +
        `${nuevaFechaInicio}${nuevaFechaFin ? ' - ' + nuevaFechaFin : ''}` +
        (motivo?.trim() ? `: ${motivo.trim()}` : '');
      historial.usuario_id = usuarioId;

      await this.historialRepository.save(historial);

      await this.notificarReprogramacion(solicitudActualizada, fechaAnteriorInicio, fechaAnteriorFin, motivo);

      console.log('Solicitud reprogramada:', solicitudActualizada.id);
      return solicitudActualizada;
    } catch (error) {
      console.error('Error al reprogramar solicitud:', error);
      throw error;
    }
  }

  /**
   * RRHH sube/reemplaza un documento (boleta, constancia, etc.) de cualquier
   * solicitud ya aprobada — distinto del comprobante que sube el propio
   * colaborador al crearla.
   */
  async subirBoletaVacaciones(
    solicitudId: number,
    rutaArchivo: string,
    departamentoIdRestringido?: number[],
  ): Promise<SolicitudTramite> {
    const solicitud = await this.solicitudRepository.findOne({
      where: { id: solicitudId },
      relations: ['empleado'],
    });

    if (!solicitud) {
      throw new OperationalError(404, 'Solicitud no encontrada');
    }

    if (
      departamentoIdRestringido !== undefined &&
      !departamentoIdRestringido.includes(solicitud.empleado?.departamento_id!)
    ) {
      throw new OperationalError(403, 'No tienes permisos para gestionar solicitudes de otro departamento');
    }

    if (solicitud.estado !== 'aprobada') {
      throw new OperationalError(400, 'Solo se puede subir la boleta a una solicitud ya aprobada');
    }

    solicitud.url_boleta_vacaciones = rutaArchivo;
    solicitud.updated_at = new Date();

    return this.solicitudRepository.save(solicitud);
  }

  /**
   * Obtener solicitudes del usuario logueado (resuelve su empleado por usuario_id)
   */
  async obtenerMisSolicitudes(usuarioId: number) {
    try {
      console.log('📋 [obtenerMisSolicitudes] Buscando empleado para usuario_id:', usuarioId);

      const empleado = await this.empleadoRepository.findOne({ where: { usuario_id: usuarioId } });
      if (!empleado) {
        console.warn('📋 [obtenerMisSolicitudes] Sin empleado asociado al usuario:', usuarioId);
        return [];
      }

      const solicitudes = await this.solicitudRepository.find({
        where: { empleado_id: empleado.id },
        relations: ['empleado', 'empleado.departamento', 'empleado.usuario', 'historial'],
        order: { created_at: 'DESC' },
      });

      console.log('📋 [obtenerMisSolicitudes] Solicitudes encontradas:', solicitudes.length);
      return solicitudes;
    } catch (error) {
      console.error('❌ [obtenerMisSolicitudes] Error:', error);
      throw error;
    }
  }

  /**
   * Mapa departamento_id -> nombre del líder a cargo (propio + departamentos
   * extra que supervisa). Mismo criterio que usa el backend para decidir a
   * quién llega la notificación por correo (ver crearNotificacionSolicitudCreada).
   */
  private async mapaLideresPorDepartamento(): Promise<Map<number, string>> {
    const mapa = new Map<number, string>();

    const empleadosLideres = await this.empleadoRepository.find({
      where: { usuario: { rol: 'lider' } },
      relations: ['usuario'],
    });

    for (const empleado of empleadosLideres) {
      if (empleado.departamento_id && !mapa.has(empleado.departamento_id)) {
        mapa.set(empleado.departamento_id, `${empleado.nombre} ${empleado.apellido}`);
      }
    }

    const extras = await this.liderDepartamentoExtraRepository.find();
    for (const extra of extras) {
      if (mapa.has(extra.departamento_id)) continue;
      const empleadoLider = await this.empleadoRepository.findOne({
        where: { usuario_id: extra.usuario_id },
      });
      if (empleadoLider) {
        mapa.set(extra.departamento_id, `${empleadoLider.nombre} ${empleadoLider.apellido}`);
      }
    }

    return mapa;
  }

  /** Quién debe autorizar esta solicitud: mismo criterio que la notificación por correo */
  private quienDebeAutorizar(solicitud: SolicitudTramite, lideresPorDepartamento: Map<number, string>): string {
    if (solicitud.empleado?.usuario?.rol === 'lider') {
      return 'RRHH + Marco (líder sin supervisor propio)';
    }

    const lider = solicitud.empleado?.departamento_id
      ? lideresPorDepartamento.get(solicitud.empleado.departamento_id)
      : undefined;

    return lider ? `${lider} + RRHH` : 'Solo RRHH (sin líder asignado)';
  }

  /**
   * Obtener todas las solicitudes pendientes (admin) o solo las de un
   * departamento (líder, cuando se pasa departamentoId)
   */
  async obtenerSolicitudesPendientes(departamentoId?: number[]) {
    try {
      const where: any = { estado: 'pendiente' };
      if (departamentoId !== undefined) {
        where.empleado = { departamento_id: In(departamentoId) };
      }

      const solicitudes = await this.solicitudRepository.find({
        where,
        relations: ['empleado', 'empleado.departamento', 'empleado.usuario', 'historial'],
        order: { created_at: 'ASC' },
      });

      const lideresPorDepartamento = await this.mapaLideresPorDepartamento();

      return solicitudes.map((s) => ({
        ...s,
        empleado_nombre_completo: s.empleado
          ? `${s.empleado.nombre} ${s.empleado.apellido}`
          : '-',
        departamento_nombre: s.empleado?.departamento?.nombre || '-',
        quien_autoriza: this.quienDebeAutorizar(s, lideresPorDepartamento),
      }));
    } catch (error) {
      console.error('Error al obtener solicitudes pendientes:', error);
      throw error;
    }
  }

  /**
   * Obtener solicitudes aprobadas, opcionalmente filtradas por mes de inicio
   * ('YYYY-MM') y/o tipo de trámite. Admin: todas; líder: solo su departamento.
   */
  async obtenerSolicitudesAprobadas(departamentoId?: number[], mes?: string, tipo?: string) {
    try {
      const solicitudes = await this.solicitudRepository
        .createQueryBuilder('s')
        .leftJoinAndSelect('s.empleado', 'empleado')
        .leftJoinAndSelect('empleado.departamento', 'departamento')
        .leftJoinAndSelect('empleado.usuario', 'usuario')
        .where('s.estado = :estado', { estado: 'aprobada' })
        .andWhere(departamentoId !== undefined ? 'empleado.departamento_id IN (:...departamentoId)' : '1=1', {
          departamentoId,
        })
        .andWhere(mes ? "to_char(s.fecha_inicio, 'YYYY-MM') = :mes" : '1=1', { mes })
        .andWhere(tipo ? 's.tipo = :tipo' : '1=1', { tipo })
        .orderBy('s.fecha_inicio', 'DESC')
        .getMany();

      return solicitudes.map((s) => ({
        ...s,
        empleado_nombre_completo: s.empleado
          ? `${s.empleado.nombre} ${s.empleado.apellido}`
          : '-',
        departamento_nombre: s.empleado?.departamento?.nombre || '-',
      }));
    } catch (error) {
      console.error('Error al obtener solicitudes aprobadas:', error);
      throw error;
    }
  }

  /**
   * Empleados con una solicitud aprobada (vacaciones, permiso, etc.) que cubre el día de hoy,
   * para no mostrarlos como "aún no ha iniciado" en los resúmenes de asistencia del día.
   */
  async obtenerAusentesHoy(): Promise<
    { empleado_id: number; nombre_completo: string; tipo: TipoTramite; fecha_fin: string }[]
  > {
    const hoy = hoyLocal();

    const solicitudes = await this.solicitudRepository
      .createQueryBuilder('s')
      .leftJoinAndSelect('s.empleado', 'empleado')
      .where('s.estado = :estado', { estado: 'aprobada' })
      .andWhere('s.fecha_inicio <= :hoy', { hoy })
      .andWhere('COALESCE(s.fecha_fin, s.fecha_inicio) >= :hoy', { hoy })
      .getMany();

    return solicitudes.map((s) => ({
      empleado_id: s.empleado_id,
      nombre_completo: s.empleado ? `${s.empleado.nombre} ${s.empleado.apellido}` : '-',
      tipo: s.tipo,
      fecha_fin: s.fecha_fin || s.fecha_inicio,
    }));
  }

  /**
   * Obtener resumen de solicitudes
   */
  async obtenerResumen() {
    try {
      const pendientes = await this.solicitudRepository.count({
        where: { estado: 'pendiente' },
      });

      const aprobadas = await this.solicitudRepository.count({
        where: { estado: 'aprobada' },
      });

      const rechazadas = await this.solicitudRepository.count({
        where: { estado: 'rechazada' },
      });

      const vacaciones = await this.solicitudRepository.count({
        where: { tipo: 'vacaciones' },
      });

      const ausencias = await this.solicitudRepository.count({
        where: { tipo: 'ausencia' },
      });

      return {
        pendientes,
        aprobadas,
        rechazadas,
        vacaciones,
        ausencias,
      };
    } catch (error) {
      console.error('Error al obtener resumen:', error);
      throw error;
    }
  }

  async obtenerEmpleadoPorUsuario(usuarioId: number): Promise<Empleado | null> {
    return this.empleadoRepository.findOne({ where: { usuario_id: usuarioId } });
  }

  /**
   * Fecha de inicio del período de vacaciones actual: el aniversario más
   * reciente de la fecha de ingreso (mismo mes/día) que ya haya pasado,
   * o la propia fecha de ingreso si el empleado aún no cumple su primer año.
   */
  private fechaInicioPeriodoActual(fechaIngreso: Date, hoy: Date): Date {
    const aniversarioEsteAnio = new Date(hoy.getFullYear(), fechaIngreso.getMonth(), fechaIngreso.getDate());
    if (aniversarioEsteAnio <= hoy) {
      return aniversarioEsteAnio > fechaIngreso ? aniversarioEsteAnio : fechaIngreso;
    }
    const aniversarioAnioPasado = new Date(hoy.getFullYear() - 1, fechaIngreso.getMonth(), fechaIngreso.getDate());
    return aniversarioAnioPasado > fechaIngreso ? aniversarioAnioPasado : fechaIngreso;
  }

  /**
   * Cálculo de saldo de vacaciones por acumulación diaria proporcional,
   * en vivo día a día (igual a lo que contabilidad calcula a mano en su
   * Excel, pero sin que haga falta actualizarlo nunca):
   *
   *   diasAcumuladosPeriodoActual = (díasTranscurridosDesdeElAniversario * cupoAnual) / 365
   *   diasDisponibles = saldoCerrado + diasAcumuladosPeriodoActual - diasUsadosEnElPeriodoActual
   *
   * `vacaciones_saldo_base` es la suma de los períodos de aniversario YA
   * cerrados (importada una vez del Excel de contabilidad) — un número
   * estable que no cambia con el tiempo. El período actual (el que sigue
   * corriendo) nunca se congela: se recalcula desde el aniversario más
   * reciente en cada consulta, así nunca se desincroniza.
   *
   * Los "usados" solo cuentan solicitudes aprobadas con fecha_inicio IGUAL
   * O POSTERIOR a `vacaciones_saldo_base_fecha` (la fecha de la "foto" del
   * Excel que se usó para calcular el saldo cerrado), no desde el inicio
   * del período actual. Esto evita restar dos veces una vacación cuyo día
   * cae dentro del rango del período actual pero que en realidad se cobró
   * contra un período viejo ya cerrado (y por lo tanto ya reflejado en el
   * saldo cerrado) — el caso típico es alguien que arrastraba saldo de un
   * período anterior y lo gastó apenas hace poco.
   */
  private calcularSaldoDeEmpleado(
    empleado: Empleado,
    solicitudesAprobadasDelEmpleado: SolicitudTramite[],
    hoy: Date = new Date(),
  ) {
    const cupoAnual = empleado.dias_vacaciones_anuales ?? 15;
    const saldoCerrado = parseFloat(empleado.vacaciones_saldo_base as any) || 0;
    const fechaIngreso = new Date(empleado.fecha_ingreso || hoy);
    const fechaBase = this.fechaInicioPeriodoActual(fechaIngreso, hoy);
    const fechaCorteUsados = empleado.vacaciones_saldo_base_fecha
      ? new Date(empleado.vacaciones_saldo_base_fecha)
      : fechaBase;

    const diasTranscurridos = Math.max(0, Math.floor((hoy.getTime() - fechaBase.getTime()) / 86400000));
    const diasAcumuladosPeriodoActual = (diasTranscurridos * cupoAnual) / 365;

    const diasUsados = solicitudesAprobadasDelEmpleado
      .filter((s) => new Date(s.fecha_inicio) >= fechaCorteUsados)
      .reduce((sum, s) => sum + (parseFloat(s.dias_solicitados as any) || 0), 0);

    // Desglose por período (igual a como RRHH lo lleva a mano): los días
    // usados se descuentan primero del saldo de períodos ya cerrados, y solo
    // si no alcanza, del período actual que sigue corriendo (FIFO, sin
    // importar en qué fecha exacta se tomó la vacación).
    const consumidoDeAnterior = Math.min(saldoCerrado, diasUsados);
    const saldoPeriodoAnterior = Math.max(0, Math.round(saldoCerrado - consumidoDeAnterior));
    const acumuladoPeriodoActual = Math.max(
      0,
      Math.round(diasAcumuladosPeriodoActual - (diasUsados - consumidoDeAnterior)),
    );

    return {
      cupoAnual,
      diasAcumulados: Math.round(diasAcumuladosPeriodoActual),
      diasUsados,
      diasDisponibles: Math.max(0, Math.round(saldoCerrado + diasAcumuladosPeriodoActual - diasUsados)),
      saldoPeriodoAnterior,
      acumuladoPeriodoActual,
      fechaInicioPeriodoActual: formatFechaLocal(fechaBase),
    };
  }

  /**
   * Saldo de vacaciones de un empleado, calculado en vivo a la fecha de hoy.
   * El parámetro `anio` se conserva por compatibilidad con llamadas
   * anteriores, pero ya no afecta el cálculo (el acumulado es continuo,
   * no reinicia cada año calendario).
   */
  async obtenerSaldoVacaciones(empleadoId: number, anio?: number, departamentoIdRestringido?: number[]) {
    const empleado = await this.empleadoRepository.findOne({ where: { id: empleadoId } });
    if (!empleado) {
      throw new OperationalError(404, 'Empleado no encontrado');
    }

    if (departamentoIdRestringido !== undefined && !departamentoIdRestringido.includes(empleado.departamento_id)) {
      throw new OperationalError(403, 'No tienes permisos para ver el saldo de otro departamento');
    }

    const solicitudesAprobadas = await this.solicitudRepository
      .createQueryBuilder('solicitud')
      .where('solicitud.empleado_id = :empleadoId', { empleadoId })
      .andWhere('solicitud.tipo = :tipo', { tipo: 'vacaciones' })
      .andWhere('solicitud.estado = :estado', { estado: 'aprobada' })
      .getMany();

    const { cupoAnual, diasUsados, diasDisponibles, saldoPeriodoAnterior, acumuladoPeriodoActual, fechaInicioPeriodoActual } =
      this.calcularSaldoDeEmpleado(empleado, solicitudesAprobadas);

    return {
      empleadoId,
      anio: anio || new Date().getFullYear(),
      cupoAnual,
      diasUsados,
      diasDisponibles,
      saldoPeriodoAnterior,
      acumuladoPeriodoActual,
      fechaInicioPeriodoActual,
      fechaIngreso: empleado.fecha_ingreso || null,
    };
  }

  /**
   * Saldo de vacaciones de TODOS los empleados (activos), calculado en vivo,
   * en una sola consulta agrupada — para la vista de administración donde
   * se necesita ver de un vistazo cuánto tiene cada quien.
   */
  async obtenerSaldosVacacionesMasivo(anio?: number, departamentoId?: number[]) {
    let queryEmpleados = this.empleadoRepository
      .createQueryBuilder('empleado')
      .where('empleado.estado = :estado', { estado: 'activo' });

    if (departamentoId?.length) {
      queryEmpleados = queryEmpleados.andWhere('empleado.departamento_id IN (:...departamentoId)', { departamentoId });
    }

    const empleados = await queryEmpleados.getMany();
    if (empleados.length === 0) return [];

    const empleadoIds = empleados.map((e) => e.id);

    const solicitudesAprobadas = await this.solicitudRepository
      .createQueryBuilder('solicitud')
      .where('solicitud.empleado_id IN (:...empleadoIds)', { empleadoIds })
      .andWhere('solicitud.tipo = :tipo', { tipo: 'vacaciones' })
      .andWhere('solicitud.estado = :estado', { estado: 'aprobada' })
      .getMany();

    const solicitudesPorEmpleado = new Map<number, SolicitudTramite[]>();
    for (const s of solicitudesAprobadas) {
      const lista = solicitudesPorEmpleado.get(s.empleado_id) || [];
      lista.push(s);
      solicitudesPorEmpleado.set(s.empleado_id, lista);
    }

    const hoy = new Date();

    return empleados.map((empleado) => {
      const {
        cupoAnual,
        diasUsados,
        diasDisponibles,
        saldoPeriodoAnterior,
        acumuladoPeriodoActual,
        fechaInicioPeriodoActual,
      } = this.calcularSaldoDeEmpleado(empleado, solicitudesPorEmpleado.get(empleado.id) || [], hoy);
      return {
        empleadoId: empleado.id,
        nombre: `${empleado.nombre} ${empleado.apellido}`,
        departamentoId: empleado.departamento_id,
        anio: anio || hoy.getFullYear(),
        cupoAnual,
        diasUsados,
        diasDisponibles,
        saldoPeriodoAnterior,
        acumuladoPeriodoActual,
        fechaInicioPeriodoActual,
        fechaIngreso: empleado.fecha_ingreso || null,
      };
    });
  }

  /**
   * Crear notificación: solicitud creada
   */
  private async crearNotificacionSolicitudCreada(
    solicitud: SolicitudTramite,
    empleado: Empleado,
  ): Promise<void> {
    try {
      const emailEmpleado = empleado.usuario?.email || 'sin-email@nettic.com';

      // Destinatarios: supervisor del departamento del empleado (si tiene correo
      // configurado) + RRHH siempre. Se deduplica por si coinciden.
      const destinatarios = new Set<string>();
      const emailSupervisor = empleado.departamento?.email_supervisor;
      if (emailSupervisor) destinatarios.add(emailSupervisor);
      if (config.notificaciones.emailRrhh) destinatarios.add(config.notificaciones.emailRrhh);

      // Cuando quien pide el permiso es un líder (no un empleado normal), además
      // de RRHH se avisa a este correo fijo, porque un líder no tiene un supervisor
      // configurado en su propio departamento que revise su solicitud.
      if (empleado.usuario?.rol === 'lider') {
        destinatarios.add('mixcoy@nettic.com.gt');
      }

      if (destinatarios.size === 0) {
        console.warn('⚠️ Solicitud creada sin destinatarios de notificación (falta email_supervisor y RRHH_EMAIL)');
        return;
      }

      // Usar la plantilla HTML
      const template = emailTemplates.solicitudCreada(
        {
          nombre: empleado.nombre,
          apellido: empleado.apellido,
          email: emailEmpleado,
        },
        {
          tipo: solicitud.tipo,
          fecha_inicio: solicitud.fecha_inicio,
          fecha_fin: solicitud.fecha_fin,
          motivo: solicitud.motivo,
        }
      );

      for (const destinatario of destinatarios) {
        const notificacion = new NotificacionEmail();
        notificacion.solicitud_id = solicitud.id;
        notificacion.tipo = 'solicitud_creada';
        notificacion.destinatario = destinatario;
        notificacion.asunto = template.asunto;
        notificacion.cuerpo = template.cuerpo;
        notificacion.estado = 'pendiente';

        await this.notificacionRepository.save(notificacion);
      }

      console.log(`✅ Notificación de solicitud creada guardada para ${destinatarios.size} destinatario(s)`);
    } catch (error) {
      console.error('❌ Error al crear notificación de solicitud:', error);
      // No lanzar error para no romper el flujo
    }
  }

  /**
   * Crear notificación: cambio de estado
   */
  private async notificarReprogramacion(
    solicitud: SolicitudTramite,
    fechaAnteriorInicio: string,
    fechaAnteriorFin: string | null,
    motivo?: string,
  ): Promise<void> {
    const empleado = solicitud.empleado;

    try {
      const emailEmpleado = empleado?.usuario?.email || 'empleado@nettic.com';
      const template = emailTemplates.solicitudReprogramada(
        { nombre: empleado?.nombre || 'Empleado', apellido: empleado?.apellido || '' },
        solicitud,
        fechaAnteriorInicio,
        fechaAnteriorFin,
        motivo,
      );

      const notificacion = new NotificacionEmail();
      notificacion.solicitud_id = solicitud.id;
      notificacion.tipo = 'aprobada'; // reutiliza la categoría; sigue siendo una solicitud aprobada
      notificacion.destinatario = emailEmpleado;
      notificacion.asunto = template.asunto;
      notificacion.cuerpo = template.cuerpo;
      notificacion.estado = 'pendiente';

      await this.notificacionRepository.save(notificacion);
    } catch (error) {
      console.error('❌ Error al crear notificación de reprogramación:', error);
    }

    // Aviso inmediato por Telegram, si el empleado tiene su cuenta vinculada
    try {
      const chatId = empleado?.usuario?.telegram_chat_id;
      if (chatId) {
        const nuevaFecha = solicitud.fecha_fin
          ? `${solicitud.fecha_inicio} a ${solicitud.fecha_fin}`
          : solicitud.fecha_inicio;
        await telegramService.enviarMensaje(
          chatId,
          `📅 Tu solicitud de ${solicitud.tipo} (ya aprobada) cambió de fecha: ahora es ${nuevaFecha}.` +
            (motivo?.trim() ? ` Motivo: ${motivo.trim()}` : ''),
        );
      }
    } catch (error) {
      console.error('❌ Error al enviar Telegram de reprogramación:', error);
    }
  }

  private async crearNotificacionCambioEstado(
    solicitud: SolicitudTramite,
    estadoAnterior: string,
    estadoNuevo: string,
  ): Promise<void> {
    try {
      const empleado = solicitud.empleado;
      const emailEmpleado = empleado?.usuario?.email || 'empleado@nettic.com';

      // Obtener la plantilla correcta según el estado
      let template;
      if (estadoNuevo === 'aprobada') {
        template = emailTemplates.solicitudAprobada(
          {
            nombre: empleado?.nombre || 'Empleado',
            apellido: empleado?.apellido || '',
          },
          {
            tipo: solicitud.tipo,
            fecha_inicio: solicitud.fecha_inicio,
            fecha_fin: solicitud.fecha_fin,
            observacion: solicitud.observacion_admin,
          }
        );
      } else if (estadoNuevo === 'rechazada') {
        template = emailTemplates.solicitudRechazada(
          {
            nombre: empleado?.nombre || 'Empleado',
            apellido: empleado?.apellido || '',
          },
          {
            tipo: solicitud.tipo,
            fecha_inicio: solicitud.fecha_inicio,
            fecha_fin: solicitud.fecha_fin,
          },
          solicitud.observacion_admin || 'Sin motivo especificado'
        );
      } else {
        // Para otros estados, no enviar notificación por ahora
        return;
      }

      const notificacion = new NotificacionEmail();
      notificacion.solicitud_id = solicitud.id;
      notificacion.tipo = estadoNuevo === 'aprobada' ? 'aprobada' : 'rechazada';
      notificacion.destinatario = emailEmpleado;
      notificacion.asunto = template.asunto;
      notificacion.cuerpo = template.cuerpo;
      notificacion.estado = 'pendiente';

      await this.notificacionRepository.save(notificacion);
      console.log('✅ Notificación de cambio de estado guardada');
    } catch (error) {
      console.error('❌ Error al crear notificación de cambio:', error);
    }
  }
}
