import { Response, NextFunction } from 'express';
import { AuthRequest } from '@middleware/auth.middleware';
import { descansoService } from '@services/descanso.service';
import { OperationalError } from '@middleware/errorHandler';

export class DescansoController {
  // GET /api/descansos?mes=YYYY-MM  o  GET /api/descansos?anio=YYYY
  async listar(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const mes = req.query.mes ? String(req.query.mes) : undefined;
      const anio = req.query.anio ? String(req.query.anio) : undefined;

      let descansos;
      if (mes) {
        if (!/^\d{4}-\d{2}$/.test(mes)) {
          throw new OperationalError(400, 'Parámetro mes inválido, se espera YYYY-MM');
        }
        descansos = await descansoService.listarPorDepartamentos(req.departamentoId, mes);
      } else if (anio) {
        if (!/^\d{4}$/.test(anio)) {
          throw new OperationalError(400, 'Parámetro anio inválido, se espera YYYY');
        }
        descansos = await descansoService.listarPorDepartamentosDelAnio(req.departamentoId, Number(anio));
      } else {
        throw new OperationalError(400, 'Se requiere el parámetro mes (YYYY-MM) o anio (YYYY)');
      }

      return res.status(200).json({
        exitoso: true,
        data: descansos.map((d) => ({
          id: d.id,
          empleado_id: d.empleado_id,
          empleado_nombre: d.empleado ? `${d.empleado.nombre} ${d.empleado.apellido}` : '-',
          fecha: d.fecha,
          trabaja: d.trabaja,
        })),
      });
    } catch (error) {
      next(error);
    }
  }

  // GET /api/descansos/empleados - empleados de mi equipo, para elegir a quién marcarle descanso
  async listarEmpleados(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const empleados = await descansoService.listarEmpleadosDeDepartamentos(req.departamentoId);

      return res.status(200).json({
        exitoso: true,
        data: empleados.map((e) => ({ id: e.id, nombre: `${e.nombre} ${e.apellido}`, trabaja_sabado: e.trabaja_sabado })),
      });
    } catch (error) {
      next(error);
    }
  }

  // POST /api/descansos { empleado_id, fecha, trabaja }
  async crear(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { empleado_id, fecha, trabaja } = req.body;
      if (!empleado_id || !fecha || trabaja === undefined) {
        throw new OperationalError(400, 'empleado_id, fecha y trabaja son requeridos');
      }

      const descanso = await descansoService.crear(
        Number(empleado_id),
        String(fecha).slice(0, 10),
        !!trabaja,
        req.departamentoId,
        req.userId!,
      );

      return res.status(201).json({ exitoso: true, data: descanso });
    } catch (error) {
      next(error);
    }
  }

  // DELETE /api/descansos/:id
  async eliminar(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { id } = req.params;
      const resultado = await descansoService.eliminar(Number(id), req.departamentoId);

      return res.status(200).json({ exitoso: true, data: resultado });
    } catch (error) {
      next(error);
    }
  }

  // GET /api/descansos/hoy
  async hoy(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const descansos = await descansoService.obtenerDescansosHoy();

      return res.status(200).json({ exitoso: true, data: descansos });
    } catch (error) {
      next(error);
    }
  }
}

export const descansoController = new DescansoController();
