import { telegramService } from '@services/telegram.service';
import { alertasService } from '@services/alertas.service';
import { limpiezaService } from '@services/limpieza.service';
import { config } from '@config/env';

/** Limpieza de datos antiguos: corre una vez al día, cerca de la madrugada */
const HORA_LIMPIEZA = { hora: 3, minuto: 0 };
let ultimaLimpiezaDia: string | null = null;

function yaPasoLaHora({ hora, minuto }: { hora: number; minuto: number }): boolean {
  const ahora = new Date();
  const objetivo = new Date();
  objetivo.setHours(hora, minuto, 0, 0);
  return ahora >= objetivo;
}

/**
 * Tareas programadas (CRON): alertas por Telegram (jornada sin cerrar,
 * recordatorio de check-in) y el cierre automático de jornadas olvidadas.
 */
export function inicializarAlertasTelegram() {
  // El cierre automático de jornadas olvidadas no depende de Telegram: debe
  // correr siempre, aunque el bot no esté configurado (el aviso al técnico
  // simplemente se omite si no tiene chat vinculado).
  setInterval(() => {
    alertasService.cerrarJornadasOlvidadas().catch((error) => {
      console.error('Error al cerrar jornadas olvidadas:', error);
    });
    alertasService.marcarAsistenciaAutomaticaSiFalta().catch((error) => {
      console.error('Error al marcar asistencia automática:', error);
    });

    const hoyStr = new Date().toDateString();
    if (yaPasoLaHora(HORA_LIMPIEZA) && ultimaLimpiezaDia !== hoyStr) {
      ultimaLimpiezaDia = hoyStr;
      limpiezaService.purgarDatosAntiguos().catch((error) => {
        console.error('Error al purgar datos antiguos:', error);
      });
    }
  }, 15 * 60 * 1000);

  if (!config.telegram.botToken) {
    console.warn(
      '⚠️ Telegram no está configurado (TELEGRAM_BOT_TOKEN). Las alertas por Telegram no se enviarán.',
    );
    return;
  }

  console.log('✅ Tareas de alertas por Telegram inicializadas');

  // Revisar mensajes nuevos del bot (vinculación de cuentas) cada 5 segundos
  setInterval(() => {
    telegramService.procesarActualizaciones().catch((error) => {
      console.error('Error al procesar actualizaciones de Telegram:', error);
    });
  }, 5 * 1000);

  // Revisar jornadas sin cerrar y recordatorio de no-inicio cada 15 minutos
  setInterval(() => {
    alertasService.revisarJornadasLargas().catch((error) => {
      console.error('Error al revisar jornadas largas:', error);
    });
    alertasService.revisarRecordatorioNoInicio().catch((error) => {
      console.error('Error al revisar recordatorio de no-inicio:', error);
    });
  }, 15 * 60 * 1000);
}
