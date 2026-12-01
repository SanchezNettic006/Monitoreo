import multer, { StorageEngine } from 'multer';
import path from 'path';
import fs from 'fs';
import { config } from '@config/env';

// Crear carpeta uploads si no existe
export const uploadDir = path.join(process.cwd(), 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Configurar almacenamiento
const storage: StorageEngine = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    // Nombre único: timestamp + nombre original
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + path.extname(file.originalname));
  },
});

// Filtro de archivos (solo imágenes)
const fileFilter = (req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const allowedTypes = /jpeg|jpg|png|gif/;
  const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
  const mimetype = allowedTypes.test(file.mimetype);

  if (mimetype && extname) {
    cb(null, true);
  } else {
    cb(new Error('Solo se permiten imágenes (jpeg, jpg, png, gif)'));
  }
};

// Crear middleware
// Las fotos de cámara de celular (sobre todo al aire libre, con buena luz)
// suelen pesar 6-10MB en buena resolución, así que el límite se deja generoso.
export const uploadFoto = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: config.upload.maxSize,
  },
});

// Para comprobantes de trámites (cita médica, boleta de vacaciones, etc.): a
// veces es una foto tomada con el celular, a veces un PDF exportado del
// sistema de planilla o de IGSS, así que acepta ambos.
const fileFilterDocumento = (req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const allowedTypes = /jpeg|jpg|png|gif|pdf/;
  const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
  const mimetype = allowedTypes.test(file.mimetype);

  if (mimetype && extname) {
    cb(null, true);
  } else {
    cb(new Error('Solo se permiten imágenes (jpeg, jpg, png, gif) o PDF'));
  }
};

export const uploadDocumento = multer({
  storage,
  fileFilter: fileFilterDocumento,
  limits: {
    fileSize: config.upload.maxSize,
  },
});
