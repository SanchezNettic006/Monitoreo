import fs from 'fs';
import path from 'path';
import { AppDataSource } from '@config/database';
import { RecordAsistencia } from '@entities/RecordAsistencia';
import { FotoAsistencia } from '@entities/FotoAsistencia';
import { HoraExtra } from '@entities/HoraExtra';
import { PausaAsistencia } from '@entities/PausaAsistencia';
import { ComentarioHoraExtra } from '@entities/ComentarioHoraExtra';
import { SolicitudTramite } from '@entities/SolicitudTramite';
import { formatFechaLocal } from '@utils/fecha.utils';
import { uploadDir } from '@utils/upload';

const MESES_RETENCION = 3;

/**
 * Limpieza de datos antiguos para no quedarse sin espacio en disco (este
 * sistema es el que más fotos sube a diario). Después de 3 meses:
 * - Asistencia diaria y horas extra: se borra TODO (registro + foto), porque
 *   nada más en el sistema depende de leer asistencia vieja.
 * - Solicitudes de trámites: solo se borra el ARCHIVO (comprobante/boleta),
 *   la fila se queda para siempre — el cálculo de saldo de vacaciones suma
 *   solicitudes aprobadas desde la fecha de corte de cada empleado, que
 *   puede ser de hace mucho más de 3 meses; borrar la fila le devolvería
 *   días de vacaciones ya gastados.
 */
export class LimpiezaService {
  private recordRepository = AppDataSource.getRepository(RecordAsistencia);
  private fotoRepository = AppDataSource.getRepository(FotoAsistencia);
  private horaExtraRepository = AppDataSource.getRepository(HoraExtra);
  private solicitudRepository = AppDataSource.getRepository(SolicitudTramite);

  private fechaCorte(): string {
    const fecha = new Date();
    fecha.setMonth(fecha.getMonth() - MESES_RETENCION);
    return formatFechaLocal(fecha);
  }

  private eliminarArchivoSiExiste(urlRelativa?: string | null): void {
    if (!urlRelativa) return;
    const nombreArchivo = path.basename(urlRelativa);
    const rutaCompleta = path.join(uploadDir, nombreArchivo);
    fs.unlink(rutaCompleta, (error) => {
      if (error && error.code !== 'ENOENT') {
        console.error(`Error al eliminar archivo ${rutaCompleta}:`, error);
      }
    });
  }

  async purgarDatosAntiguos(): Promise<void> {
    const fechaCorte = this.fechaCorte();

    await this.purgarAsistenciaYHorasExtra(fechaCorte);
    await this.purgarArchivosDeSolicitudes(fechaCorte);
  }

  private async purgarAsistenciaYHorasExtra(fechaCorte: string): Promise<void> {
    const records = await this.recordRepository
      .createQueryBuilder('record')
      .select('record.id')
      .where('record.fecha_asistencia < :fechaCorte', { fechaCorte })
      .getMany();
    const recordIds = records.map((r) => r.id);

    // Horas extra ligadas a esos registros + sueltas (sin registro) que ya pasaron el corte
    const horaExtraQuery = this.horaExtraRepository
      .createQueryBuilder('horaExtra')
      .select('horaExtra.id')
      .where('horaExtra.hora_inicio < :fechaCorte', { fechaCorte });
    if (recordIds.length > 0) {
      horaExtraQuery.orWhere('horaExtra.record_asistencia_id IN (:...recordIds)', { recordIds });
    }
    const horasExtra = await horaExtraQuery.getMany();
    const horaExtraIds = horasExtra.map((h) => h.id);

    if (recordIds.length === 0 && horaExtraIds.length === 0) return;

    // Fotos (de asistencia y de horas extra): borrar archivo físico antes que la fila
    const condicionesFoto: string[] = [];
    const paramsFoto: Record<string, number[]> = {};
    if (recordIds.length > 0) {
      condicionesFoto.push('foto.record_asistencia_id IN (:...recordIds)');
      paramsFoto.recordIds = recordIds;
    }
    if (horaExtraIds.length > 0) {
      condicionesFoto.push('foto.hora_extra_id IN (:...horaExtraIds)');
      paramsFoto.horaExtraIds = horaExtraIds;
    }

    const fotos = condicionesFoto.length
      ? await this.fotoRepository.createQueryBuilder('foto').where(condicionesFoto.join(' OR '), paramsFoto).getMany()
      : [];

    for (const foto of fotos) {
      this.eliminarArchivoSiExiste(foto.url_foto);
    }
    if (fotos.length > 0) {
      await this.fotoRepository.delete(fotos.map((f) => f.id));
    }

    if (recordIds.length > 0) {
      await AppDataSource.getRepository(PausaAsistencia)
        .createQueryBuilder()
        .delete()
        .where('record_asistencia_id IN (:...recordIds)', { recordIds })
        .execute();

      await AppDataSource.getRepository(ComentarioHoraExtra)
        .createQueryBuilder()
        .delete()
        .where('record_asistencia_id IN (:...recordIds)', { recordIds })
        .execute();
    }

    if (horaExtraIds.length > 0) {
      await this.horaExtraRepository.delete(horaExtraIds);
    }

    if (recordIds.length > 0) {
      await this.recordRepository.delete(recordIds);
    }

    console.log(
      `🧹 Limpieza de datos antiguos: ${recordIds.length} registros de asistencia, ${horaExtraIds.length} horas extra y ${fotos.length} fotos eliminados (antes de ${fechaCorte})`,
    );
  }

  private async purgarArchivosDeSolicitudes(fechaCorte: string): Promise<void> {
    const solicitudes = await this.solicitudRepository
      .createQueryBuilder('solicitud')
      .where('solicitud.created_at < :fechaCorte', { fechaCorte })
      .andWhere('(solicitud.url_foto IS NOT NULL OR solicitud.url_boleta_vacaciones IS NOT NULL)')
      .getMany();

    if (solicitudes.length === 0) return;

    for (const solicitud of solicitudes) {
      this.eliminarArchivoSiExiste(solicitud.url_foto);
      this.eliminarArchivoSiExiste(solicitud.url_boleta_vacaciones);
    }

    await this.solicitudRepository
      .createQueryBuilder()
      .update(SolicitudTramite)
      .set({ url_foto: () => 'NULL', url_boleta_vacaciones: () => 'NULL' })
      .where('id IN (:...ids)', { ids: solicitudes.map((s) => s.id) })
      .execute();

    console.log(
      `🧹 Limpieza de datos antiguos: ${solicitudes.length} archivos de solicitudes eliminados, filas conservadas (antes de ${fechaCorte})`,
    );
  }
}

export const limpiezaService = new LimpiezaService();
