import multer from 'multer';
import path from 'path';
import fs from 'fs';
import sharp from 'sharp';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// All uploads land in <project root>/uploads
export const UPLOAD_DIR = path.join(__dirname, '../../uploads');

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const unique = `${file.fieldname}-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, unique);
  },
});

// Builds a file filter that accepts only the given extensions/mimetypes
const imageFilter = (pattern, label) => (req, file, cb) => {
  const extOk = pattern.test(path.extname(file.originalname).toLowerCase());
  const mimeOk = pattern.test(file.mimetype);
  if (extOk && mimeOk) {
    return cb(null, true);
  }
  const err = new Error(`Only ${label} files are allowed`);
  err.statusCode = 400;
  cb(err);
};

const IMAGE_COMPRESSION_RATIO = 0.3; // Keep 30% quality => ~70% compression target

const compressSingleImage = async (file) => {
  const ext = path.extname(file.filename).toLowerCase();
  const tempOutputPath = `${file.path}.tmp`;
  const baseImage = sharp(file.path).rotate();

  if (ext === '.jpg' || ext === '.jpeg') {
    await baseImage.jpeg({ quality: Math.round(IMAGE_COMPRESSION_RATIO * 100) }).toFile(tempOutputPath);
  } else if (ext === '.png') {
    await baseImage.png({ compressionLevel: 9, adaptiveFiltering: true }).toFile(tempOutputPath);
  } else if (ext === '.webp') {
    await baseImage.webp({ quality: Math.round(IMAGE_COMPRESSION_RATIO * 100) }).toFile(tempOutputPath);
  } else {
    return;
  }

  await fs.promises.rename(tempOutputPath, file.path);
};

const collectUploadedFiles = (req) => {
  if (req.file) {
    return [req.file];
  }
  if (!req.files) {
    return [];
  }
  if (Array.isArray(req.files)) {
    return req.files;
  }
  return Object.values(req.files).flat();
};

const compressUploadedImages = async (req, res, next) => {
  const uploadedFiles = collectUploadedFiles(req);
  try {
    await Promise.all(uploadedFiles.map((file) => compressSingleImage(file)));
    next();
  } catch (error) {
    const err = new Error(`Failed to compress uploaded image: ${error.message}`);
    err.statusCode = 500;
    next(err);
  }
};

const withImageCompression = (middleware) => (req, res, next) => {
  middleware(req, res, (err) => {
    if (err) {
      return next(err);
    }
    compressUploadedImages(req, res, next);
  });
};

export const upload = multer({
  storage,
  fileFilter: imageFilter(/jpeg|jpg|png|webp/, 'image (jpeg, jpg, png, webp)'),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB per file
});

// PNG-only uploader (e.g. vehicle-type icons)
export const uploadPng = multer({
  storage,
  fileFilter: imageFilter(/png/, 'PNG image'),
  limits: { fileSize: 5 * 1024 * 1024 },
});

// --- Convenience middlewares per flow ---

// User registration: a single profile image
export const uploadUserProfile = withImageCompression(upload.single('profileImage'));

// Vehicle type: a single PNG icon
export const uploadVehicleTypeIcon = withImageCompression(uploadPng.single('icon'));

// Vehicle registration: up to 3 vehicle images + RC front/back
export const uploadVehicleDocs = withImageCompression(upload.fields([
  { name: 'vehicleImages', maxCount: 3 },
  { name: 'rcFrontImage', maxCount: 1 },
  { name: 'rcBackImage', maxCount: 1 },
]));

// Driver profile edit: photo + DL images (no vehicle files)
export const uploadDriverDocs = withImageCompression(upload.fields([
  { name: 'profileImage', maxCount: 1 },
  { name: 'dlFrontImage', maxCount: 1 },
  { name: 'dlBackImage', maxCount: 1 },
]));

// Step-wise driver onboarding. Step 3 (the vehicle) reuses uploadVehicleDocs above.
export const uploadDriverPersonal = withImageCompression(upload.fields([
  { name: 'profileImage', maxCount: 1 },
]));

export const uploadDriverLicence = withImageCompression(upload.fields([
  { name: 'dlFrontImage', maxCount: 1 },
  { name: 'dlBackImage', maxCount: 1 },
]));

// Full driver onboarding: driver documents + vehicle documents in one request
export const uploadDriverOnboarding = withImageCompression(upload.fields([
  { name: 'profileImage', maxCount: 1 },
  { name: 'dlFrontImage', maxCount: 1 },
  { name: 'dlBackImage', maxCount: 1 },
  { name: 'vehicleImages', maxCount: 3 },
  { name: 'rcFrontImage', maxCount: 1 },
  { name: 'rcBackImage', maxCount: 1 },
]));

// Manual KYC: photos of the Aadhaar card, front and back
export const uploadManualKyc = withImageCompression(upload.fields([
  { name: 'aadhaarFrontImage', maxCount: 1 },
  { name: 'aadhaarBackImage', maxCount: 1 },
]));

// Admin portal, driver onboarding and documents: every driver/vehicle document slot in one
// uploader. Images everywhere; `otherDocument` (an extra labelled document) may also be a PDF.
const ADMIN_DOC_IMAGE = /jpeg|jpg|png|webp/;
const ADMIN_DOC_ANY = /jpeg|jpg|png|webp|pdf/;
const adminDriverDocFilter = (req, file, cb) => {
  const pattern = file.fieldname === 'otherDocument' ? ADMIN_DOC_ANY : ADMIN_DOC_IMAGE;
  const label = file.fieldname === 'otherDocument' ? 'image or PDF' : 'image (jpeg, jpg, png, webp)';
  return imageFilter(pattern, label)(req, file, cb);
};
export const uploadAdminDriverFiles = withImageCompression(multer({
  storage,
  fileFilter: adminDriverDocFilter,
  limits: { fileSize: 5 * 1024 * 1024 },
}).fields([
  { name: 'profileImage', maxCount: 1 },
  { name: 'dlFrontImage', maxCount: 1 },
  { name: 'dlBackImage', maxCount: 1 },
  { name: 'aadhaarFrontImage', maxCount: 1 },
  { name: 'aadhaarBackImage', maxCount: 1 },
  { name: 'rcFrontImage', maxCount: 1 },
  { name: 'rcBackImage', maxCount: 1 },
  { name: 'vehicleImages', maxCount: 3 },
  { name: 'otherDocument', maxCount: 1 },
]));

// Admin portal: a single image (banners, editor images). Field name `image`.
export const uploadAdminImage = withImageCompression(upload.single('image'));
