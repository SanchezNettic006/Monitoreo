import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '@config/env';
import { AppDataSource } from '@config/database';
import { Empleado } from '@entities/Empleado';
import { LiderDepartamentoExtra } from '@entities/LiderDepartamentoExtra';
import { EncargadoCalendario } from '@entities/EncargadoCalendario';
import { OperationalError } from './errorHandler';

export interface AuthRequest extends Request {
  userId?: number;
  user?: any;
  /**
   * Solo se define cuando el usuario es 'lider': departamento(s) a los que debe
   * restringirse. Normalmente es solo el suyo propio, pero un líder puede
   * supervisar departamentos adicionales (ver lider_departamento_extra), así
   * que siempre es un arreglo aunque tenga un solo elemento.
   */
  departamentoId?: number[];
}

export const authMiddleware = (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  const token = req.headers.authorization?.split(' ')[1];

  if (!token) {
    return next(
      new OperationalError(401, 'Token no proporcionado'),
    );
  }

  try {
    const decoded: any = jwt.verify(token, config.jwt.secret);
    req.userId = decoded.id;
    req.user = decoded;
    next();
  } catch (error) {
    return next(
      new OperationalError(401, 'Token inválido o expirado'),
    );
  }
};

/** Requiere que authMiddleware se haya ejecutado antes; restringe a usuarios con rol 'admin' */
export const adminMiddleware = (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  if (req.user?.rol !== 'admin') {
    return next(new OperationalError(403, 'No tienes permisos para realizar esta acción'));
  }
  next();
};

/**
 * Requiere que authMiddleware se haya ejecutado antes; restringe a un único
 * correo (config.seguridad.superAdminEmail), aunque el usuario sea 'admin'.
 * Se usa para crear/editar/eliminar empleados y usuarios: eso debe pasar
 * siempre por una sola cuenta designada, no por cualquier administrador.
 */
export const superAdminMiddleware = (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  if ((req.user?.email || '').toLowerCase() !== config.seguridad.superAdminEmail) {
    return next(new OperationalError(403, 'Solo la cuenta administradora principal puede realizar esta acción'));
  }
  next();
};

/** Requiere que authMiddleware se haya ejecutado antes; permite 'admin' o 'lider' */
export const liderOAdminMiddleware = (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  if (req.user?.rol !== 'admin' && req.user?.rol !== 'lider') {
    return next(new OperationalError(403, 'No tienes permisos para realizar esta acción'));
  }
  next();
};

/**
 * Requiere que authMiddleware se haya ejecutado antes; permite 'admin', 'lider',
 * o un empleado normal al que se le dio acceso puntual al calendario de uno o
 * más departamentos (ver encargado_calendario) — sin volverlo líder de nada.
 */
export const liderOAdminOEncargadoCalendarioMiddleware = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  if (req.user?.rol === 'admin' || req.user?.rol === 'lider') {
    return next();
  }

  try {
    const encargadoRepository = AppDataSource.getRepository(EncargadoCalendario);
    const tieneAlguno = await encargadoRepository.count({ where: { usuario_id: req.userId } });
    if (tieneAlguno === 0) {
      return next(new OperationalError(403, 'No tienes permisos para realizar esta acción'));
    }
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Requiere que authMiddleware se haya ejecutado antes. Resuelve en req.departamentoId
 * los departamentos a los que debe restringirse el usuario, para que los controladores
 * fuercen ese filtro aunque lo intenten evadir por query params:
 * - 'admin': no restringe nada (queda undefined).
 * - 'lider': su propio departamento + los que supervise como extra (lider_departamento_extra).
 * - cualquier otro usuario: los departamentos de calendario que se le hayan asignado
 *   puntualmente (ver encargado_calendario). Sin ninguno asignado, se rechaza.
 */
export const cargarDepartamentoLider = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  if (req.user?.rol === 'admin') {
    return next();
  }

  try {
    if (req.user?.rol === 'lider') {
      const empleadoRepository = AppDataSource.getRepository(Empleado);
      const empleado = await empleadoRepository.findOne({
        where: { usuario_id: req.userId },
      });

      if (!empleado || !empleado.departamento_id) {
        return next(new OperationalError(403, 'Tu usuario líder no tiene un departamento asignado'));
      }

      const extraRepository = AppDataSource.getRepository(LiderDepartamentoExtra);
      const extras = await extraRepository.find({ where: { usuario_id: req.userId } });

      req.departamentoId = [empleado.departamento_id, ...extras.map((e) => e.departamento_id)];
      return next();
    }

    const encargadoRepository = AppDataSource.getRepository(EncargadoCalendario);
    const asignaciones = await encargadoRepository.find({ where: { usuario_id: req.userId } });
    if (asignaciones.length === 0) {
      return next(new OperationalError(403, 'No tienes departamentos de calendario asignados'));
    }

    req.departamentoId = asignaciones.map((a) => a.departamento_id);
    next();
  } catch (error) {
    next(error);
  }
};
