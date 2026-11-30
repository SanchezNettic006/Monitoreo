import { Router } from 'express';
import { SolicitudController } from '@controllers/solicitud.controller';
import {
  authMiddleware,
  adminMiddleware,
  liderOAdminMiddleware,
  cargarDepartamentoLider,
} from '@middleware/auth.middleware';
import { uploadDocumento } from '@utils/upload';

const router = Router();
const controller = new SolicitudController();

// Todas las rutas requieren autenticación
router.use(authMiddleware);

// Crear solicitud (foto opcional/obligatoria según el tipo, ver controller)
router.post('/crear', uploadDocumento.single('foto'), (req, res, next) => controller.crear(req, res, next));

// Obtener mis solicitudes
router.get('/mis-solicitudes', (req, res, next) =>
  controller.misSolicitudes(req, res, next),
);

// Vista previa de días (cualquier tipo de trámite) para un rango de fechas (antes de enviar la solicitud)
router.get('/calcular-dias', (req, res, next) =>
  controller.calcularDias(req, res, next),
);

// Obtener solicitudes pendientes (admin: todas; líder: solo su departamento)
router.get('/pendientes', liderOAdminMiddleware, cargarDepartamentoLider, (req, res, next) =>
  controller.obtenerPendientes(req, res, next),
);

// Solicitudes aprobadas, filtrables por mes (?mes=YYYY-MM) (admin: todas; líder: solo su departamento)
router.get('/aprobadas', liderOAdminMiddleware, cargarDepartamentoLider, (req, res, next) =>
  controller.obtenerAprobadas(req, res, next),
);

// Resumen de solicitudes (admin)
router.get('/resumen', adminMiddleware, (req, res, next) => controller.resumen(req, res, next));

// Empleados con solicitud aprobada vigente hoy (cualquier usuario autenticado: lo usan los resúmenes de asistencia del día)
router.get('/ausentes-hoy', (req, res, next) => controller.ausentesHoy(req, res, next));

// Mi saldo de vacaciones (cualquier usuario autenticado, ve el suyo)
router.get('/mi-saldo-vacaciones', (req, res, next) => controller.obtenerMiSaldoVacaciones(req, res, next));

// Saldo de vacaciones de todos los empleados de un vistazo (admin: todos; líder: solo su departamento)
router.get('/saldos-vacaciones', liderOAdminMiddleware, cargarDepartamentoLider, (req, res, next) =>
  controller.obtenerSaldosVacacionesMasivo(req, res, next),
);

// Saldo de vacaciones de un empleado (admin: cualquiera; líder: solo de su departamento) - debe ir después de /saldos-vacaciones
router.get('/saldo-vacaciones/:empleadoId', liderOAdminMiddleware, cargarDepartamentoLider, (req, res, next) =>
  controller.obtenerSaldoVacaciones(req, res, next),
);

// Reprogramar (cambiar fecha de) una solicitud ya aprobada (admin: cualquiera; líder: solo su departamento)
router.patch('/:id/reprogramar', liderOAdminMiddleware, cargarDepartamentoLider, (req, res, next) =>
  controller.reprogramar(req, res, next),
);

// Subir/reemplazar la boleta de vacaciones de una solicitud ya aprobada (admin: cualquiera; líder: solo su departamento)
router.post(
  '/:id/boleta',
  liderOAdminMiddleware,
  cargarDepartamentoLider,
  uploadDocumento.single('boleta'),
  (req, res, next) => controller.subirBoletaVacaciones(req, res, next),
);

// Cambiar estado de solicitud (admin: cualquiera; líder: solo su departamento) - debe ir al final porque usa :id
router.patch('/:id/estado', liderOAdminMiddleware, cargarDepartamentoLider, (req, res, next) =>
  controller.cambiarEstado(req, res, next),
);

export default router;
