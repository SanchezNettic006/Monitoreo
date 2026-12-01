import { AppDataSource } from '@config/database';
import { RecordAsistencia } from '@entities/RecordAsistencia';
import { Empleado } from '@entities/Empleado';
import { Usuario } from '@entities/Usuario';
import { HoraExtra } from '@entities/HoraExtra';
import { Departamento } from '@entities/Departamento';
import { DiaCalendario } from '@entities/DiaCalendario';
import { SolicitudTramite } from '@entities/SolicitudTramite';
import { AsignacionProyecto } from '@entities/AsignacionProyecto';
import { config } from '@config/env';
import { enumerarFechas, formatFechaLocal, hoyLocal } from '@utils/fecha.utils';
import { SolicitudService } from '@services/solicitud.service';
import { descansoService } from '@services/descanso.service';
import { DescansoEmpleado } from '@entities/DescansoEmpleado';
import { OperationalError } from '@middleware/errorHandler';
import path from 'path';
import { Between, In } from 'typeorm';

/**
 * Agrupa los tipos de trámite en los 4 "buckets" de la ficha de ausencias del
 * empleado: el calendario y las tarjetas de resumen no distinguen cada tipo
 * (serían demasiados colores en un cuadrito de 13px), pero el historial sí
 * muestra el tipo real y específico de cada uno.
 */
function bucketDeAusencia(tipo: string): 'vacaciones' | 'permiso' | 'reposicion' | 'otros' {
  if (tipo === 'vacaciones') return 'vacaciones';
  if (tipo === 'permiso_personal') return 'permiso';
  if (tipo === 'ausencia') return 'reposicion'; // se muestra como "Reposición"
  return 'otros';
}

interface FiltrosAsistencia {
  empleadoId?: number;
  /** Búsqueda parcial (ILIKE) contra nombre + apellido del empleado */
  nombreEmpleado?: string;
  /** 'YYYY-MM-DD' — se compara contra columnas 'date' sin conversión de zona horaria */
  fechaInicio?: string;
  fechaFin?: string;
  departamentoId?: number[];
  page?: number;
  limit?: number;
}

export class ReportesService {
  private recordAsistenciaRepository = AppDataSource.getRepository(RecordAsistencia);
  private empleadoRepository = AppDataSource.getRepository(Empleado);
  private horaExtraRepository = AppDataSource.getRepository(HoraExtra);
  private usuarioRepository = AppDataSource.getRepository(Usuario);
  private departamentoRepository = AppDataSource.getRepository(Departamento);
  private diaCalendarioRepository = AppDataSource.getRepository(DiaCalendario);
  private solicitudRepository = AppDataSource.getRepository(SolicitudTramite);
  private asignacionProyectoRepository = AppDataSource.getRepository(AsignacionProyecto);
  private solicitudService = new SolicitudService();

  /**
   * Historial de asistencias del propio usuario logueado (empleado o admin viendo lo suyo)
   */
  async obtenerMisAsistencias(usuarioId: number, filtros: Omit<FiltrosAsistencia, 'empleadoId' | 'departamentoId'>) {
    const empleado = await this.empleadoRepository.findOne({ where: { usuario_id: usuarioId } });

    if (!empleado) {
      return { data: [], total: 0, page: filtros.page || 1, limit: filtros.limit || 20, pages: 0 };
    }

    return this.obtenerAsistencias({ ...filtros, empleadoId: empleado.id });
  }

  /**
   * Obtener asistencias con filtros y paginación
   * Incluye registros de asistencia + horas extras independientes
   */
  async obtenerAsistencias(filtros: FiltrosAsistencia) {
    try {
      const {
        empleadoId,
        nombreEmpleado,
        fechaInicio,
        fechaFin,
        departamentoId,
        page = 1,
        limit = 20,
      } = filtros;

      console.log('Obteniendo asistencias con filtros:', { empleadoId, nombreEmpleado, fechaInicio, fechaFin, departamentoId, page, limit });

      // Obtener registros de asistencia normales
      let queryAsistencia = this.recordAsistenciaRepository
        .createQueryBuilder('record')
        .leftJoinAndSelect('record.empleado', 'empleado')
        .leftJoinAndSelect('empleado.departamento', 'departamento')
        .leftJoinAndSelect('empleado.grupo', 'grupo')
        .leftJoinAndSelect('record.pausas', 'pausas')
        .leftJoinAndSelect('record.fotos', 'fotos')
        .leftJoinAndSelect('record.horasExtras', 'horasExtras')
        .leftJoinAndSelect('horasExtras.fotos', 'fotosHoraExtra');

      // Filtros asistencia
      if (empleadoId) {
        queryAsistencia.andWhere('record.empleado_id = :empleadoId', { empleadoId });
      }
      if (nombreEmpleado) {
        queryAsistencia.andWhere("CONCAT(empleado.nombre, ' ', empleado.apellido) ILIKE :nombreEmpleado", {
          nombreEmpleado: `%${nombreEmpleado}%`,
        });
      }
      if (departamentoId?.length) {
        queryAsistencia.andWhere('empleado.departamento_id IN (:...departamentoId)', { departamentoId });
      }
      if (fechaInicio && fechaFin) {
        queryAsistencia.andWhere('record.fecha BETWEEN :fechaInicio AND :fechaFin', {
          fechaInicio,
          fechaFin,
        });
      }

      const records = await queryAsistencia
        .orderBy('record.fecha', 'DESC')
        .getMany();

      // Proyecto vigente el día de cada registro, según el grupo del empleado en ese momento
      const grupoIds = [...new Set(records.map((r) => r.empleado.grupo_id).filter((id): id is number => !!id))];
      const asignaciones = grupoIds.length
        ? await this.asignacionProyectoRepository
            .createQueryBuilder('a')
            .where('a.grupo_id IN (:...grupoIds)', { grupoIds })
            .getMany()
        : [];

      const proyectoDelDia = (grupoId: number | undefined, fecha: string): string | null => {
        if (!grupoId) return null;
        const vigente = asignaciones.find(
          (a) => a.grupo_id === grupoId && a.fecha_inicio <= fecha && (!a.fecha_fin || a.fecha_fin >= fecha),
        );
        return vigente?.nombre_proyecto || null;
      };

      // Obtener horas extras SIN record_asistencia_id (independientes)
      let queryHorasExtras = this.horaExtraRepository
        .createQueryBuilder('horaExtra')
        .leftJoinAndSelect('horaExtra.usuario', 'usuario')
        .leftJoinAndSelect('usuario.empleado', 'empleado')
        .leftJoinAndSelect('empleado.departamento', 'departamento')
        .leftJoinAndSelect('horaExtra.fotos', 'fotos')
        .where('horaExtra.record_asistencia_id IS NULL'); // Solo las independientes

      // Filtros horas extras
      if (empleadoId) {
        queryHorasExtras.andWhere('empleado.id = :empleadoId', { empleadoId });
      }
      if (nombreEmpleado) {
        queryHorasExtras.andWhere("CONCAT(empleado.nombre, ' ', empleado.apellido) ILIKE :nombreEmpleado", {
          nombreEmpleado: `%${nombreEmpleado}%`,
        });
      }
      if (departamentoId?.length) {
        queryHorasExtras.andWhere('departamento.id IN (:...departamentoId)', { departamentoId });
      }
      if (fechaInicio && fechaFin) {
        // hora_inicio es timestamp: el límite superior debe cubrir todo el último día
        queryHorasExtras.andWhere('horaExtra.hora_inicio >= :inicioTs', {
          inicioTs: `${fechaInicio} 00:00:00`,
        });
        queryHorasExtras.andWhere('horaExtra.hora_inicio <= :finTs', {
          finTs: `${fechaFin} 23:59:59.999`,
        });
      }

      const horasExtras = await queryHorasExtras
        .orderBy('horaExtra.hora_inicio', 'DESC')
        .getMany();

      // Convertir registros de asistencia al formato de reportes
      const datosAsistencia = records.map((r) => {
        const ticketsDelDia = r.horasExtras || [];
        const todosRevisados = ticketsDelDia.length > 0 && ticketsDelDia.every((t) => t.estado_aprobacion !== 'pendiente');
        const horasExtras = todosRevisados
          ? ticketsDelDia.reduce((sum, t) => sum + (t.horas_aprobadas ? parseFloat(t.horas_aprobadas as any) : 0), 0)
          : r.horas_extra;
        const horasExtrasPendiente = ticketsDelDia.length > 0 && !todosRevisados;

        return {
        id: r.id,
        tipo: 'asistencia' as const,
        empleado: r.empleado.nombre + ' ' + r.empleado.apellido,
        departamento: r.empleado.departamento?.nombre,
        fecha: r.fecha,
        entrada: r.hora_entrada,
        salida: r.hora_salida,
        horasTrabajadas: r.horas_trabajadas,
        cierreAutomatico: r.cierre_automatico,
        totalPausas: r.total_pausas,
        horasExtras,
        horasExtrasPendiente,
        duracionHoraExtra: null,
        estado: r.estado,
        descripcionTrabajo: r.descripcion_trabajo || null,
        latitudEntrada: r.latitud_entrada,
        longitudEntrada: r.longitud_entrada,
        latitudSalida: r.latitud_salida,
        longitudSalida: r.longitud_salida,
        // Ubicación de cada ticket de hora extra reportado dentro de esta jornada
        // (además de la entrada/salida general de la jornada)
        ticketsUbicacion: ticketsDelDia.map((t) => ({
          numeroTicket: t.numero_ticket,
          latitudInicio: t.latitud_inicio,
          longitudInicio: t.longitud_inicio,
          latitudFin: t.latitud_fin,
          longitudFin: t.longitud_fin,
        })),
        // Prioriza el proyecto que el propio técnico reportó ese día al cerrar
        // jornada; si el registro es anterior a esa función, se usa el cálculo
        // viejo basado en el grupo asignado (menos preciso, pero mejor que nada).
        proyecto: r.proyecto_trabajado || proyectoDelDia(r.empleado.grupo_id, r.fecha),
        fotos: [
          ...(r.fotos || []).map(f => ({
            id: f.id,
            tipo: f.tipo,
            url_foto: `${config.server.baseUrl}/uploads/${path.basename(f.url_foto)}`,
          })),
          // Prefijo "ext_" para distinguir fotos de hora extra en la misma fila
          ...(r.horasExtras?.flatMap(he => he.fotos || []).map(f => ({
            id: f.id,
            tipo: `ext_${f.tipo}`,
            url_foto: `${config.server.baseUrl}/uploads/${path.basename(f.url_foto)}`,
          })) || []),
        ],
        };
      });

      // Convertir horas extras al formato de reportes
      const datosHorasExtras = horasExtras.map((he) => {
        const duracion = he.duracion ? parseFloat(he.duracion as any) : null;
        return {
          id: he.id,
          tipo: 'horaExtra' as const,
          empleado: `${he.usuario?.empleado?.nombre} ${he.usuario?.empleado?.apellido}` || 'Desconocido',
          departamento: he.usuario?.empleado?.departamento?.nombre || '-',
          fecha: he.hora_inicio,
          entrada: null,
          salida: null,
          horasTrabajadas: null,
          totalPausas: null,
          horasExtras: null,
          duracionHoraExtra: duracion,
          estado: he.estado,
          latitudEntrada: he.latitud_inicio,
          longitudEntrada: he.longitud_inicio,
          latitudSalida: he.latitud_fin,
          longitudSalida: he.longitud_fin,
          fotos: he.fotos?.map(f => ({
            id: f.id,
            tipo: f.tipo,
            url_foto: `${config.server.baseUrl}/uploads/${path.basename(f.url_foto)}`,
          })) || [],
        };
      });

      // Días no trabajados por festivos/no laborables o trámites aprobados (solo si hay rango de fechas)
      const datosEventos = fechaInicio && fechaFin
        ? await this.obtenerDatosEventosSinAsistencia(records, empleadoId, departamentoId, fechaInicio, fechaFin)
        : [];

      // Combinar y ordenar por fecha
      const datos = [...datosAsistencia, ...datosHorasExtras, ...datosEventos].sort((a, b) => {
        const fechaA = new Date(a.fecha).getTime();
        const fechaB = new Date(b.fecha).getTime();
        return fechaB - fechaA; // Descendente
      });

      // Paginar el resultado combinado
      const skip = (page - 1) * limit;
      const datosPage = datos.slice(skip, skip + limit);

      console.log('Registros encontrados:', datos.length, 'En página:', datosPage.length);

      return {
        data: datosPage,
        total: datos.length,
        page,
        limit,
        pages: Math.ceil(datos.length / limit),
      };
    } catch (error) {
      console.error('Error en obtenerAsistencias:', error);
      throw error;
    }
  }

  /**
   * Genera filas sintéticas para días festivos/no laborables o trámites aprobados
   * en los que el empleado no tiene un registro de asistencia real
   */
  private async obtenerDatosEventosSinAsistencia(
    records: RecordAsistencia[],
    empleadoId: number | undefined,
    departamentoId: number[] | undefined,
    fechaInicio: string,
    fechaFin: string,
  ) {
    let queryEmpleados = this.empleadoRepository
      .createQueryBuilder('empleado')
      .leftJoinAndSelect('empleado.departamento', 'departamento')
      .where('empleado.estado = :estado', { estado: 'activo' });

    if (empleadoId) {
      queryEmpleados.andWhere('empleado.id = :empleadoId', { empleadoId });
    } else {
      // En la vista general (sin empleado específico), no fabricar filas de
      // festivo/vacaciones para quienes marcan en reloj biométrico físico
      queryEmpleados.andWhere('empleado.solo_tramites = false');
    }
    if (departamentoId?.length) {
      queryEmpleados.andWhere('empleado.departamento_id IN (:...departamentoId)', { departamentoId });
    }

    const empleados = await queryEmpleados.getMany();

    // Usamos strings YYYY-MM-DD para comparar contra la columna 'date', evitando
    // que TypeORM reformatee un Date con la zona horaria local y desplace el día.
    // 'medio_dia' (24/31 dic, etc.) queda fuera: sigue siendo un día laborable
    // normal para efectos de asistencia — solo cuenta medio día al pedir
    // vacaciones (ver SolicitudService.calcularDiasSolicitud).
    const diasEspeciales = await this.diaCalendarioRepository.find({
      where: { fecha: Between(fechaInicio, fechaFin), tipo: In(['festivo', 'no_laborable']) },
      relations: ['empleadosExceptuados'],
    });

    const solicitudesAprobadas = await this.solicitudRepository
      .createQueryBuilder('solicitud')
      .where('solicitud.estado = :estado', { estado: 'aprobada' })
      .andWhere('solicitud.fecha_inicio <= :fechaFin', { fechaFin })
      .andWhere('COALESCE(solicitud.fecha_fin, solicitud.fecha_inicio) >= :fechaInicio', { fechaInicio })
      .getMany();

    // Fechas ya cubiertas por un registro de asistencia real (empleadoId-YYYY-MM-DD)
    const fechasConRegistro = new Set(
      records.map((r) => `${r.empleado.id}-${formatFechaLocal(r.fecha)}`),
    );

    const nombreTipoTramite: Record<string, string> = {
      vacaciones: 'Vacaciones',
      ausencia: 'Reposición',
      cambio_jornada: 'Cambio de jornada',
      permiso_personal: 'Permiso personal',
      motivo_familiar: 'Motivo familiar',
      cita_medica_programada: 'Cita médica programada',
      cita_medica_emergencia: 'Cita médica de emergencia',
      enfermedad: 'Enfermedad',
      estudios_academicos: 'Estudios / actividades académicas',
      cumpleanos: 'Cumpleaños',
      fidelidad: 'Fidelidad',
    };

    const eventos: any[] = [];
    const fechasDelRango = enumerarFechas(fechaInicio, fechaFin);

    for (const empleado of empleados) {
      for (const fechaStr of fechasDelRango) {
        const clave = `${empleado.id}-${fechaStr}`;
        if (fechasConRegistro.has(clave)) continue;

        const diaEspecial = diasEspeciales.find(
          (d) => formatFechaLocal(d.fecha) === fechaStr && !d.empleadosExceptuados?.some((e) => e.id === empleado.id),
        );
        const solicitud = solicitudesAprobadas.find((s) => {
          if (s.empleado_id !== empleado.id) return false;
          const inicio = formatFechaLocal(s.fecha_inicio);
          const fin = s.fecha_fin ? formatFechaLocal(s.fecha_fin) : inicio;
          return fechaStr >= inicio && fechaStr <= fin;
        });

        if (!diaEspecial && !solicitud) continue;

        const motivo = solicitud
          ? `${nombreTipoTramite[solicitud.tipo] || solicitud.tipo}${solicitud.motivo ? ' - ' + solicitud.motivo : ''}`
          : `${diaEspecial!.tipo === 'festivo' ? 'Feriado' : 'Día no laborable'} - ${diaEspecial!.nombre}`;

        eventos.push({
          id: `evento-${empleado.id}-${fechaStr}`,
          tipo: 'evento' as const,
          empleado: `${empleado.nombre} ${empleado.apellido}`,
          departamento: empleado.departamento?.nombre,
          fecha: fechaStr,
          entrada: null,
          salida: null,
          horasTrabajadas: null,
          totalPausas: null,
          horasExtras: null,
          duracionHoraExtra: null,
          estado: 'no_trabajado',
          motivo,
          fotos: [],
        });
      }
    }

    return eventos;
  }

  /**
   * Obtener resumen de estadísticas generales
   */
  async obtenerResumen() {
    try {
      // Presente hoy
      const presenteHoy = await this.recordAsistenciaRepository
        .createQueryBuilder('record')
        .where('record.fecha = :hoy', { hoy: hoyLocal() })
        .getCount();

      // Total empleados (excluye a quienes marcan en reloj biométrico físico,
      // no por esta app, para no inflar el denominador de "% presentes")
      const totalEmpleados = await this.empleadoRepository
        .createQueryBuilder('empleado')
        .where('empleado.estado = :estado', { estado: 'activo' })
        .andWhere('empleado.solo_tramites = false')
        .getCount();

      // Horas extras APROBADAS este mes (las pendientes de revisión no cuentan
      // hasta que el admin las apruebe, ver flujo de revisión de horas extra)
      const ahora = new Date();
      const inicioMes = new Date(ahora.getFullYear(), ahora.getMonth(), 1);
      const finMes = new Date(ahora.getFullYear(), ahora.getMonth() + 1, 0, 23, 59, 59, 999);

      const resultado = await this.horaExtraRepository
        .createQueryBuilder('he')
        .select('SUM(CAST(he.horas_aprobadas AS NUMERIC))', 'totalExtras')
        .where('he.estado_aprobacion = :estado', { estado: 'aprobada' })
        .andWhere('he.hora_inicio BETWEEN :inicio AND :fin', { inicio: inicioMes, fin: finMes })
        .getRawOne();

      const horasExtrasAlMes = resultado?.totalExtras ? parseFloat(resultado.totalExtras) : 0;

      // Promedio de pausas
      const pausasPromedio = await this.recordAsistenciaRepository
        .createQueryBuilder('record')
        .select('AVG(CAST(record.total_pausas AS NUMERIC))', 'promedio')
        .getRawOne();

      const promedioPausas = pausasPromedio?.promedio ? parseFloat(pausasPromedio.promedio) : 0;

      return {
        presenteHoy: presenteHoy || 0,
        totalEmpleados: totalEmpleados || 0,
        horasExtrasAlMes: Math.round(horasExtrasAlMes * 100) / 100,
        promedioPausas: Math.round(promedioPausas * 100) / 100,
      };
    } catch (error) {
      console.error('Error en obtenerResumen:', error);
      return {
        presenteHoy: 0,
        totalEmpleados: 0,
        horasExtrasAlMes: 0,
        promedioPausas: 0,
      };
    }
  }

  /**
   * Obtener historial de un empleado
   */
  async obtenerHistorialEmpleado(empleadoId: number, meses: number = 3) {
    try {
      const fechaInicio = new Date();
      fechaInicio.setMonth(fechaInicio.getMonth() - meses);

      const records = await this.recordAsistenciaRepository
        .createQueryBuilder('record')
        .leftJoinAndSelect('record.pausas', 'pausas')
        .where('record.empleado_id = :empleadoId', { empleadoId })
        .andWhere('record.fecha >= :fechaInicio', { fechaInicio: formatFechaLocal(fechaInicio) })
        .orderBy('record.fecha', 'DESC')
        .getMany();

      return {
        registros: records.length,
        diasTrabajados: records.filter((r) => r.estado === 'finalizado').length,
        totalHoras: records.reduce((sum, r) => sum + (r.horas_trabajadas || 0), 0),
        totalExtras: records.reduce((sum, r) => sum + (r.horas_extra || 0), 0),
        totalPausas: records.reduce((sum, r) => sum + (r.total_pausas || 0), 0),
        records: records.map((r) => ({
          id: r.id,
          fecha: r.fecha,
          entrada: r.hora_entrada,
          salida: r.hora_salida,
          horasTrabajadas: r.horas_trabajadas,
          horasExtras: r.horas_extra,
          totalPausas: r.total_pausas,
          pausas: r.pausas?.map((p) => ({
            tipo: p.tipo_pausa,
            inicio: p.hora_inicio,
            fin: p.hora_fin,
            duracion: p.duracion,
          })),
          estado: r.estado,
        })),
      };
    } catch (error) {
      console.error('Error en obtenerHistorialEmpleado:', error);
      return {
        registros: 0,
        diasTrabajados: 0,
        totalHoras: 0,
        totalExtras: 0,
        totalPausas: 0,
        records: [],
      };
    }
  }

  /**
   * Obtener asistencias por departamento
   */
  async obtenerPorDepartamento() {
    try {
      const result = await this.recordAsistenciaRepository
        .createQueryBuilder('record')
        .select("COALESCE(departamento.nombre, 'Sin departamento')", 'departamento')
        .addSelect('COUNT(record.id)', 'total')
        .addSelect("COUNT(CASE WHEN record.estado = 'finalizado' THEN 1 END)", 'presentes')
        .addSelect('AVG(CAST(record.horas_trabajadas AS NUMERIC))', 'promedio_horas')
        .addSelect('SUM(CAST(record.horas_extra AS NUMERIC))', 'total_extras')
        .leftJoin('record.empleado', 'empleado')
        .leftJoin('empleado.departamento', 'departamento')
        .groupBy('COALESCE(departamento.id, 0)')
        .addGroupBy("COALESCE(departamento.nombre, 'Sin departamento')")
        .getRawMany();

      return result.map((r) => ({
        departamento: r.departamento || 'Sin departamento',
        total: parseInt(r.total || 0),
        presentes: parseInt(r.presentes || 0),
        promedioHoras: r.promedio_horas ? parseFloat(r.promedio_horas) : 0,
        totalExtras: r.total_extras ? parseFloat(r.total_extras) : 0,
      }));
    } catch (error) {
      console.error('Error en obtenerPorDepartamento:', error);
      return [];
    }
  }

  /**
   * Diagnóstico - mostrar datos crudos de la BD
   */
  async diagnostico() {
    try {
      const records = await this.recordAsistenciaRepository
        .createQueryBuilder('record')
        .select('record.id')
        .addSelect('record.fecha_asistencia')
        .addSelect('record.check_in')
        .addSelect('record.check_out')
        .addSelect('record.horas_trabajadas')
        .addSelect('record.total_pausas')
        .addSelect('record.horas_extra')
        .limit(5)
        .orderBy('record.fecha_asistencia', 'DESC')
        .getRawMany();

      return {
        totalRecords: records.length,
        records: records.map(r => ({
          id: r.record_id,
          fecha: r.record_fecha_asistencia,
          checkIn: r.record_check_in,
          checkOut: r.record_check_out,
          horasTrabajadas: r.record_horas_trabajadas,
          totalPausas: r.record_total_pausas,
          horasExtra: r.record_horas_extra,
        })),
      };
    } catch (error) {
      console.error('Error en diagnostico:', error);
      throw error;
    }
  }

  /**
   * Recalcular horas trabajadas basado en check-in/check-out
   */
  async recalcularHoras() {
    try {
      // Obtener todos los registros con entrada/salida - QUERY CRUDA
      const registros = await this.recordAsistenciaRepository
        .query(`
          SELECT 
            id,
            check_in,
            check_out,
            horas_trabajadas
          FROM record_asistencia
          WHERE check_in IS NOT NULL AND check_out IS NOT NULL
          LIMIT 10
        `);

      console.log(`Total de registros con entrada/salida: ${registros.length}`);
      console.log('Registros crudos:', registros);

      let procesados = 0;
      for (const record of registros) {
        const entrada = new Date(record.check_in);
        const salida = new Date(record.check_out);
        const diffMs = salida.getTime() - entrada.getTime();
        const horas = parseFloat((diffMs / (1000 * 60 * 60)).toFixed(2));

        console.log(`Registro ${record.id}: ${entrada} - ${salida} = ${horas}h`);

        // Actualizar usando query cruda
        await this.recordAsistenciaRepository.query(
          `UPDATE record_asistencia SET horas_trabajadas = $1 WHERE id = $2`,
          [horas, record.id]
        );
        procesados++;
      }

      console.log(`Registros procesados: ${procesados}`);

      return {
        procesados,
        mensaje: `Se recalcularon ${procesados} registros`,
        totalEncontrados: registros.length,
      };
    } catch (error) {
      console.error('Error en recalcularHoras:', error);
      throw error;
    }
  }

  /**
   * Rango de fechas de un mes 'YYYY-MM', acotado a hoy si el mes está en curso
   * (para no contar como "pendientes" días que todavía no han ocurrido)
   */
  private rangoDelMes(mes: string): { fechaInicio: string; fechaFin: string } {
    const [anio, mesNum] = mes.split('-').map(Number);
    const fechaInicio = `${mes}-01`;
    const ultimoDia = new Date(anio, mesNum, 0).getDate();
    const finMes = `${mes}-${String(ultimoDia).padStart(2, '0')}`;
    const hoy = hoyLocal();
    return { fechaInicio, fechaFin: finMes < hoy ? finMes : hoy };
  }

  /**
   * Clasifica, para un conjunto de empleados y un rango de fechas, cada día como
   * 'reportado' (tiene check-out), 'justificado' (feriado/no laborable/permiso
   * aprobado — no cuenta como día laborable) o 'pendiente' (debía reportar y no lo hizo)
   */
  private async clasificarDias(empleados: Empleado[], fechaInicio: string, fechaFin: string) {
    if (fechaInicio > fechaFin || empleados.length === 0) {
      return {
        empleados,
        fechasDelRango: [] as string[],
        fechasConRegistro: new Set<string>(),
        diasEspeciales: [] as DiaCalendario[],
        solicitudesAprobadas: [] as SolicitudTramite[],
        descansos: [] as DescansoEmpleado[],
      };
    }

    const empleadoIds = empleados.map((e) => e.id);

    const records = await this.recordAsistenciaRepository
      .createQueryBuilder('record')
      .leftJoinAndSelect('record.empleado', 'empleado')
      .where('empleado.id IN (:...empleadoIds)', { empleadoIds })
      .andWhere('record.fecha BETWEEN :fechaInicio AND :fechaFin', { fechaInicio, fechaFin })
      .andWhere('record.check_out IS NOT NULL')
      .getMany();

    // Tickets de hora extra completados ese día también cuentan como "reportado",
    // aunque no haya check-in/check-out normal (p. ej. una emergencia en día no laborable)
    const horasExtraFinalizadas = await this.horaExtraRepository
      .createQueryBuilder('horaExtra')
      .leftJoinAndSelect('horaExtra.usuario', 'usuario')
      .leftJoinAndSelect('usuario.empleado', 'empleado')
      .where('empleado.id IN (:...empleadoIds)', { empleadoIds })
      .andWhere('horaExtra.estado = :estado', { estado: 'finalizada' })
      .andWhere('horaExtra.hora_inicio >= :inicioTs', { inicioTs: `${fechaInicio} 00:00:00` })
      .andWhere('horaExtra.hora_inicio <= :finTs', { finTs: `${fechaFin} 23:59:59.999` })
      .getMany();

    const diasEspeciales = await this.diaCalendarioRepository.find({
      where: { fecha: Between(fechaInicio, fechaFin), tipo: In(['festivo', 'no_laborable']) },
      relations: ['empleadosExceptuados'],
    });

    const solicitudesAprobadas = await this.solicitudRepository
      .createQueryBuilder('solicitud')
      .where('solicitud.estado = :estado', { estado: 'aprobada' })
      .andWhere('solicitud.empleado_id IN (:...empleadoIds)', { empleadoIds })
      .andWhere('solicitud.fecha_inicio <= :fechaFin', { fechaFin })
      .andWhere('COALESCE(solicitud.fecha_fin, solicitud.fecha_inicio) >= :fechaInicio', { fechaInicio })
      .getMany();

    const fechasConRegistro = new Set([
      ...records.map((r) => `${r.empleado.id}-${formatFechaLocal(r.fecha)}`),
      ...horasExtraFinalizadas
        .filter((he) => he.usuario?.empleado)
        .map((he) => `${he.usuario.empleado!.id}-${formatFechaLocal(he.hora_inicio)}`),
    ]);
    const fechasDelRango = enumerarFechas(fechaInicio, fechaFin);
    const descansos = await descansoService.obtenerEnRango(empleadoIds, fechaInicio, fechaFin);

    return { empleados, fechasDelRango, fechasConRegistro, diasEspeciales, solicitudesAprobadas, descansos };
  }

  private estadoDelDia(
    empleadoId: number,
    fecha: string,
    datos: {
      empleados: Empleado[];
      fechasConRegistro: Set<string>;
      diasEspeciales: DiaCalendario[];
      solicitudesAprobadas: SolicitudTramite[];
      descansos: DescansoEmpleado[];
    },
  ): 'reportado' | 'pendiente' | 'justificado' {
    if (datos.fechasConRegistro.has(`${empleadoId}-${fecha}`)) return 'reportado';

    // Excepción puntual del líder/admin para esta persona y fecha: manda sobre
    // cualquier otra regla (feriado, domingo/sábado, incluso una solicitud aprobada).
    // Sin excepción marcada, el día sigue el default de abajo.
    const ajuste = datos.descansos.find((d) => d.empleado_id === empleadoId && formatFechaLocal(d.fecha) === fecha);
    if (ajuste) return ajuste.trabaja ? 'pendiente' : 'justificado';

    const diaEspecial = datos.diasEspeciales.find(
      (d) => formatFechaLocal(d.fecha) === fecha && !d.empleadosExceptuados?.some((e) => e.id === empleadoId),
    );
    if (diaEspecial) return 'justificado';

    const [anio, mes, dia] = fecha.split('-').map(Number);
    const diaSemana = new Date(anio, mes - 1, dia).getDay();
    if (diaSemana === 0) return 'justificado';

    // Sábado: justificado por defecto para quien tiene "Trabaja los sábados"
    // desmarcado (líderes/admin), igual que el domingo para todos.
    if (diaSemana === 6) {
      const empleado = datos.empleados.find((e) => e.id === empleadoId);
      if (empleado && empleado.trabaja_sabado === false) return 'justificado';
    }

    const solicitud = datos.solicitudesAprobadas.find((s) => {
      if (s.empleado_id !== empleadoId) return false;
      const inicio = formatFechaLocal(s.fecha_inicio);
      const fin = s.fecha_fin ? formatFechaLocal(s.fecha_fin) : inicio;
      return fecha >= inicio && fecha <= fin;
    });
    if (solicitud) return 'justificado';

    return 'pendiente';
  }

  /**
   * Cumplimiento de reportes (días con check-out) del mes, agregado por departamento
   * y desglosado por empleado, excluyendo del cálculo los días no laborables
   */
  async obtenerCumplimientoReportes(mes: string, departamentoId?: number) {
    const { fechaInicio, fechaFin } = this.rangoDelMes(mes);

    let queryEmpleados = this.empleadoRepository
      .createQueryBuilder('empleado')
      .leftJoinAndSelect('empleado.departamento', 'departamento')
      .innerJoin('empleado.usuario', 'usuario')
      .where('empleado.estado = :estado', { estado: 'activo' })
      // El cumplimiento de reportes solo aplica a empleados, no a líderes
      .andWhere('usuario.rol != :lider', { lider: 'lider' })
      // Ni a quienes marcan asistencia en reloj biométrico físico (nunca tendrán check-out en la app)
      .andWhere('empleado.solo_tramites = false');

    if (departamentoId) {
      queryEmpleados.andWhere('empleado.departamento_id = :departamentoId', { departamentoId });
    }

    const empleados = await queryEmpleados.getMany();
    const datos = await this.clasificarDias(empleados, fechaInicio, fechaFin);

    const resumenEmpleados = empleados.map((empleado) => {
      let reportados = 0;
      let pendientes = 0;

      for (const fecha of datos.fechasDelRango) {
        const estado = this.estadoDelDia(empleado.id, fecha, datos);
        if (estado === 'reportado') reportados++;
        else if (estado === 'pendiente') pendientes++;
      }

      const diasLaborables = reportados + pendientes;
      return {
        empleadoId: empleado.id,
        nombre: `${empleado.nombre} ${empleado.apellido}`,
        departamentoId: empleado.departamento_id,
        departamento: empleado.departamento?.nombre || '-',
        diasLaborables,
        diasReportados: reportados,
        diasPendientes: pendientes,
        porcentaje: diasLaborables > 0 ? Math.round((reportados / diasLaborables) * 100) : 0,
      };
    });

    const departamentosMap = new Map<number, { departamentoId: number; departamento: string; diasLaborables: number; diasReportados: number; diasPendientes: number; empleados: typeof resumenEmpleados }>();

    for (const item of resumenEmpleados) {
      if (!departamentosMap.has(item.departamentoId)) {
        departamentosMap.set(item.departamentoId, {
          departamentoId: item.departamentoId,
          departamento: item.departamento,
          diasLaborables: 0,
          diasReportados: 0,
          diasPendientes: 0,
          empleados: [],
        });
      }
      const grupo = departamentosMap.get(item.departamentoId)!;
      grupo.diasLaborables += item.diasLaborables;
      grupo.diasReportados += item.diasReportados;
      grupo.diasPendientes += item.diasPendientes;
      grupo.empleados.push(item);
    }

    const departamentos = Array.from(departamentosMap.values())
      .map((d) => ({
        ...d,
        porcentaje: d.diasLaborables > 0 ? Math.round((d.diasReportados / d.diasLaborables) * 100) : 0,
      }))
      .sort((a, b) => a.departamento.localeCompare(b.departamento));

    return { mes, departamentos };
  }

  /**
   * Detalle día por día del cumplimiento de reportes de un empleado en un mes
   */
  async obtenerDetalleCumplimientoEmpleado(empleadoId: number, mes: string) {
    const { fechaInicio, fechaFin } = this.rangoDelMes(mes);

    const empleado = await this.empleadoRepository.findOne({ where: { id: empleadoId } });
    if (!empleado) {
      return { empleadoId, nombre: null, dias: [] };
    }

    const datos = await this.clasificarDias([empleado], fechaInicio, fechaFin);

    const dias = datos.fechasDelRango.map((fecha) => ({
      fecha,
      estado: this.estadoDelDia(empleadoId, fecha, datos),
    }));

    return {
      empleadoId,
      nombre: `${empleado.nombre} ${empleado.apellido}`,
      dias,
    };
  }

  /**
   * Horas extra aprobadas (total o parcial) del mes, agregadas por departamento
   * y desglosadas por técnico. `horas_aprobadas` ya refleja el monto aprobado
   * sea total o parcial, así que sumarlo cubre ambos casos.
   */
  async obtenerHorasAprobadas(mes: string, departamentoId?: number[], fechaInicio?: string, fechaFin?: string) {
    // Un rango de fechas explícito (Desde/Hasta) pisa al mes; si no viene,
    // se usa el mes completo como siempre.
    let inicio: Date;
    let fin: Date;
    if (fechaInicio && fechaFin) {
      inicio = new Date(`${fechaInicio}T00:00:00`);
      fin = new Date(`${fechaFin}T23:59:59.999`);
    } else {
      const [anio, mesNum] = mes.split('-').map(Number);
      inicio = new Date(anio, mesNum - 1, 1);
      fin = new Date(anio, mesNum, 0, 23, 59, 59, 999);
    }

    let query = this.horaExtraRepository
      .createQueryBuilder('he')
      .innerJoin('he.usuario', 'usuario')
      .innerJoin('usuario.empleado', 'empleado')
      .innerJoin('empleado.departamento', 'departamento')
      .select('empleado.id', 'empleadoId')
      .addSelect('empleado.nombre', 'nombre')
      .addSelect('empleado.apellido', 'apellido')
      .addSelect('departamento.id', 'departamentoId')
      .addSelect('departamento.nombre', 'departamento')
      .addSelect('SUM(CAST(he.horas_aprobadas AS NUMERIC))', 'totalHoras')
      .addSelect('COUNT(he.id)', 'totalTickets')
      .where('he.estado_aprobacion = :estado', { estado: 'aprobada' })
      .andWhere('he.hora_inicio BETWEEN :inicio AND :fin', { inicio, fin })
      .groupBy('empleado.id')
      .addGroupBy('empleado.nombre')
      .addGroupBy('empleado.apellido')
      .addGroupBy('departamento.id')
      .addGroupBy('departamento.nombre');

    if (departamentoId?.length) {
      query = query.andWhere('departamento.id IN (:...departamentoId)', { departamentoId });
    }

    const filas = await query.getRawMany();

    // Detalle: cada ticket aprobado por separado (mismo filtro, sin agrupar),
    // para que la pantalla pueda desplegar el desglose de un técnico en vez
    // de solo mostrar la suma.
    let queryDetalle = this.horaExtraRepository
      .createQueryBuilder('he')
      .innerJoin('he.usuario', 'usuario')
      .innerJoin('usuario.empleado', 'empleado')
      .innerJoin('empleado.departamento', 'departamento')
      .select('empleado.id', 'empleadoId')
      .addSelect('he.numero_ticket', 'numeroTicket')
      .addSelect('he.tipo_trabajo', 'tipoTrabajo')
      .addSelect('he.hora_inicio', 'horaInicio')
      .addSelect('he.hora_fin', 'horaFin')
      .addSelect('he.horas_aprobadas', 'horasAprobadas')
      .where('he.estado_aprobacion = :estado', { estado: 'aprobada' })
      .andWhere('he.hora_inicio BETWEEN :inicio AND :fin', { inicio, fin })
      .orderBy('he.hora_inicio', 'ASC');

    if (departamentoId?.length) {
      queryDetalle = queryDetalle.andWhere('departamento.id IN (:...departamentoId)', { departamentoId });
    }

    const filasDetalle = await queryDetalle.getRawMany();
    const detallePorEmpleado = new Map<number, { numeroTicket: string; tipoTrabajo: string; fecha: Date; horasAprobadas: number }[]>();
    for (const f of filasDetalle) {
      const empleadoId = parseInt(f.empleadoId, 10);
      const lista = detallePorEmpleado.get(empleadoId) || [];
      lista.push({
        numeroTicket: f.numeroTicket,
        tipoTrabajo: f.tipoTrabajo,
        fecha: f.horaInicio,
        horasAprobadas: Math.round(parseFloat(f.horasAprobadas || '0') * 100) / 100,
      });
      detallePorEmpleado.set(empleadoId, lista);
    }

    const tecnicos = filas.map((f) => ({
      empleadoId: parseInt(f.empleadoId, 10),
      nombre: `${f.nombre} ${f.apellido}`,
      departamentoId: parseInt(f.departamentoId, 10),
      departamento: f.departamento as string,
      totalHoras: Math.round(parseFloat(f.totalHoras || '0') * 100) / 100,
      totalTickets: parseInt(f.totalTickets, 10),
      detalle: detallePorEmpleado.get(parseInt(f.empleadoId, 10)) || [],
    }));

    const departamentosMap = new Map<number, { departamentoId: number; departamento: string; totalHoras: number; tecnicos: typeof tecnicos }>();

    for (const t of tecnicos) {
      if (!departamentosMap.has(t.departamentoId)) {
        departamentosMap.set(t.departamentoId, {
          departamentoId: t.departamentoId,
          departamento: t.departamento,
          totalHoras: 0,
          tecnicos: [],
        });
      }
      const grupo = departamentosMap.get(t.departamentoId)!;
      grupo.totalHoras += t.totalHoras;
      grupo.tecnicos.push(t);
    }

    const departamentos = Array.from(departamentosMap.values())
      .map((d) => ({
        ...d,
        totalHoras: Math.round(d.totalHoras * 100) / 100,
        tecnicos: d.tecnicos.sort((a, b) => b.totalHoras - a.totalHoras),
      }))
      .sort((a, b) => a.departamento.localeCompare(b.departamento));

    return { mes, departamentos };
  }

  /**
   * Lista de empleados para el panel izquierdo de la Ficha de Ausencias
   * (Reportes > Ausencias): nombre, departamento y saldo de vacaciones
   * pendiente, con búsqueda y los chips "Con saldo alto" / "Con faltas".
   */
  async listarFichaAusenciasEmpleados(buscar?: string, filtro?: 'saldo_alto' | 'con_faltas') {
    const empleados = await this.empleadoRepository.find({
      where: { estado: 'activo' },
      relations: ['departamento'],
    });

    const saldos = await this.solicitudService.obtenerSaldosVacacionesMasivo();
    const saldoPorEmpleado = new Map(saldos.map((s) => [s.empleadoId, s.diasDisponibles]));

    let faltasPorEmpleado = new Map<number, number>();
    if (filtro === 'con_faltas') {
      const hoy = hoyLocal();
      const inicioAnio = `${new Date().getFullYear()}-01-01`;
      const empleadosConControl = empleados.filter((e) => !e.solo_tramites);
      const datos = await this.clasificarDias(empleadosConControl, inicioAnio, hoy);
      for (const empleado of empleadosConControl) {
        let faltas = 0;
        for (const fecha of datos.fechasDelRango) {
          if (this.estadoDelDia(empleado.id, fecha, datos) === 'pendiente') faltas++;
        }
        if (faltas > 0) faltasPorEmpleado.set(empleado.id, faltas);
      }
    }

    let lista = empleados.map((e) => ({
      empleadoId: e.id,
      nombre: `${e.nombre} ${e.apellido}`,
      departamento: e.departamento?.nombre || '-',
      diasVacacionesPendientes: saldoPorEmpleado.get(e.id) ?? 0,
    }));

    if (filtro === 'saldo_alto') {
      lista = lista.filter((e) => e.diasVacacionesPendientes > 20);
    } else if (filtro === 'con_faltas') {
      lista = lista.filter((e) => faltasPorEmpleado.has(e.empleadoId));
    }

    if (buscar) {
      const texto = buscar.toLowerCase();
      lista = lista.filter(
        (e) => e.nombre.toLowerCase().includes(texto) || e.departamento.toLowerCase().includes(texto),
      );
    }

    return lista.sort((a, b) => a.nombre.localeCompare(b.nombre));
  }

  /**
   * Ficha completa de un empleado para Reportes > Ausencias: perfil, saldo de
   * vacaciones (en vivo, igual que en Trámites — no depende del año elegido),
   * resumen y calendario anual de permisos/reposición/otros/faltas, e historial.
   */
  async obtenerFichaAusenciasEmpleado(empleadoId: number, anio: number) {
    const empleado = await this.empleadoRepository.findOne({
      where: { id: empleadoId },
      relations: ['departamento'],
    });
    if (!empleado) {
      throw new OperationalError(404, 'Empleado no encontrado');
    }

    const inicioAnio = `${anio}-01-01`;
    const finAnio = `${anio}-12-31`;

    const solicitudesDelAnio = await this.solicitudRepository
      .createQueryBuilder('solicitud')
      .where('solicitud.empleado_id = :empleadoId', { empleadoId })
      .andWhere('solicitud.estado = :estado', { estado: 'aprobada' })
      .andWhere('solicitud.fecha_inicio <= :finAnio', { finAnio })
      .andWhere('COALESCE(solicitud.fecha_fin, solicitud.fecha_inicio) >= :inicioAnio', { inicioAnio })
      .getMany();

    // --- Resumen por bucket (eventos + días), vacaciones aparte porque su
    // tarjeta usa el saldo en vivo, no un conteo de este año ---
    const resumenPorBucket: Record<'permiso' | 'reposicion' | 'otros', { eventos: number; dias: number }> = {
      permiso: { eventos: 0, dias: 0 },
      reposicion: { eventos: 0, dias: 0 },
      otros: { eventos: 0, dias: 0 },
    };
    for (const s of solicitudesDelAnio) {
      const bucket = bucketDeAusencia(s.tipo);
      if (bucket === 'vacaciones') continue;
      resumenPorBucket[bucket].eventos++;
      resumenPorBucket[bucket].dias += parseFloat(s.dias_solicitados as any) || 0;
    }

    const saldoVacaciones = await this.solicitudService.obtenerSaldoVacaciones(empleadoId, anio);

    // --- Días sueltos para el calendario (sin domingos). Se arma como mapa
    // para que "presente"/"falta" (calculados después) nunca pisen un día
    // que ya tiene un tipo de ausencia real asignado. ---
    const diasMap = new Map<string, string>();
    for (const s of solicitudesDelAnio) {
      const bucket = bucketDeAusencia(s.tipo);
      const inicio = s.fecha_inicio < inicioAnio ? inicioAnio : s.fecha_inicio;
      const finSolicitud = s.fecha_fin || s.fecha_inicio;
      const fin = finSolicitud > finAnio ? finAnio : finSolicitud;
      for (const fecha of enumerarFechas(inicio, fin)) {
        const diaSemana = new Date(`${fecha}T00:00:00`).getDay();
        if (diaSemana === 0) continue; // domingo
        diasMap.set(fecha, bucket);
      }
    }

    // --- Faltas y presentes: días laborables ya transcurridos, clasificados
    // con la misma regla que Cumplimiento de Reportes — 'pendiente' (sin
    // check-out y sin trámite aprobado que lo cubra) se pinta como falta,
    // 'reportado' (sí marcó) se pinta como presente, para no confundirlo con
    // un domingo/feriado/día futuro (que simplemente no se pintan). No
    // aplica a quienes marcan en reloj biométrico físico. ---
    let faltas = 0;
    if (!empleado.solo_tramites) {
      const hoy = hoyLocal();
      const finFaltas = finAnio < hoy ? finAnio : hoy;
      if (inicioAnio <= finFaltas) {
        const datos = await this.clasificarDias([empleado], inicioAnio, finFaltas);
        for (const fecha of datos.fechasDelRango) {
          if (diasMap.has(fecha)) continue; // ya cubierto por un trámite aprobado
          const estado = this.estadoDelDia(empleadoId, fecha, datos);
          if (estado === 'pendiente') {
            diasMap.set(fecha, 'falta');
            faltas++;
          } else if (estado === 'reportado') {
            diasMap.set(fecha, 'presente');
          }
        }
      }
    }

    const dias = Array.from(diasMap, ([fecha, tipo]) => ({ fecha, tipo }));

    // --- Historial cronológico (más reciente primero), con el tipo real ---
    const aprobadorIds = [...new Set(solicitudesDelAnio.map((s) => s.aprobador_id).filter((id): id is number => !!id))];
    const aprobadores = aprobadorIds.length
      ? await this.usuarioRepository.find({ where: { id: In(aprobadorIds) }, relations: ['empleado'] })
      : [];
    const nombreAprobador = new Map(
      aprobadores.map((u) => [u.id, u.empleado ? `${u.empleado.nombre} ${u.empleado.apellido}` : u.username]),
    );

    const historial = solicitudesDelAnio
      .map((s) => ({
        tipo: s.tipo,
        fechaInicio: s.fecha_inicio,
        fechaFin: s.fecha_fin || s.fecha_inicio,
        dias: parseFloat(s.dias_solicitados as any) || 0,
        motivo: s.motivo || null,
        aprobadoPor: s.aprobador_id ? nombreAprobador.get(s.aprobador_id) || null : null,
      }))
      .sort((a, b) => (a.fechaInicio < b.fechaInicio ? 1 : -1));

    return {
      empleado: {
        id: empleado.id,
        nombre: `${empleado.nombre} ${empleado.apellido}`,
        departamento: empleado.departamento?.nombre || '-',
        cargo: empleado.cargo || null,
        fechaIngreso: empleado.fecha_ingreso || null,
      },
      anio,
      resumen: {
        vacaciones: {
          diasDisponibles: saldoVacaciones.diasDisponibles,
          diasUsados: saldoVacaciones.diasUsados,
          cupoAnual: saldoVacaciones.cupoAnual,
        },
        permiso: resumenPorBucket.permiso,
        reposicion: resumenPorBucket.reposicion,
        otros: resumenPorBucket.otros,
        faltas: { dias: faltas },
      },
      dias,
      historial,
    };
  }
}
