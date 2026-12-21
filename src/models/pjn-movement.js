const mongoose = require("mongoose");

// Lista canónica de causaTypes soportados (espejo del enum del Folder en
// law-analytics-server). Mantener sincronizado si se agregan fueros.
const CAUSA_TYPES = [
    "CausasCivil",
    "CausasComercial",
    "CausasTrabajo",
    "CausasSegSoc",
    "CausasSegSocial",
    "CausasCAF",
    "CausasCCF",
    "CausasCNE",
    "CausasCPE",
    "CausasCFP",
    "CausasCCC",
    "CausasCSJ",
    "CausasFSM",
    "CausasCPF",
    "CausasCPN",
    "CausasFBB",
    "CausasFCR",
    "CausasFCB",
    "CausasFCT",
    "CausasFGR",
    "CausasFLP",
    "CausasFMP",
    "CausasFMZ",
    "CausasFPO",
    "CausasFPA",
    "CausasFRE",
    "CausasFSA",
    "CausasFRO",
    "CausasFTU",
];

// Espejo del enum source de Causa.updateHistory (causas-civil.js:236-239).
const SCRAPING_SOURCES = [
    "scraping",
    "scraping-capsolver",
    "app",
    "api",
    "manual",
    "admin_manual",
    "error_verification_worker",
    "recovery_worker",
    "stuck_documents_worker",
    "verify_worker_recovery",
    "cache",
    "pjn-login",
    "sync",
    // pdf-backfill-worker (pjn-workers y pjn-mis-causas): fill del historial de PDFs.
    "backfill",
];

const PDF_STATUSES = [
    "pending",         // recién creado, PDF aún no descargado
    "downloading",     // worker tomó el job
    "downloaded",      // PDF en S3, OK
    "failed",          // error en descarga (ver pdfError)
    "not_applicable",  // movimiento sin URL, no hay nada que descargar
    "expired",         // link de PJN expiró antes de poder bajarlo
];

const TEXTO_STATUSES = [
    "pending",         // documento de organismo, texto aún no extraído
    "extracted",       // texto plano extraído (pdf-parse o copiado de sentencias-capturadas)
    "needs_ocr",       // PDF escaneado — en cola de OCR
    "ocr_done",        // texto extraído vía OCR
    "failed",          // error de extracción (ver textoError)
    "not_applicable",  // sin URL o escrito de parte (no se extrae texto)
];

const schema = new mongoose.Schema(
    {
        // _id determinístico: "{causaId}:{sourceId}"
        // - causaId: ObjectId de la Causa padre (24 chars hex)
        // - sourceId: hash estable generado por generatePjnMovementId
        // El causaId garantiza unicidad global; el hash solo necesita ser único
        // dentro de la causa.
        _id: { type: String },

        // === Identidad / parentesco ===
        causaId: {
            type: mongoose.Schema.Types.ObjectId,
            required: true,
            refPath: "causaType",
            index: true,
        },
        causaType: { type: String, required: true, enum: CAUSA_TYPES },
        fuero: { type: String, required: true, index: true },

        // sourceId base (sin el prefijo causaId). Útil para joins con
        // RagDocument.sourceId del subsistema RAG.
        sourceId: { type: String, required: true },

        // contentHash: los 12 chars de MD5 que componen el sourceId.
        // Útil para detectar si el contenido del movimiento cambió en re-scrape.
        contentHash: { type: String },

        // === Datos del movimiento (espejo del subdoc actual) ===
        fecha: { type: Date, index: true },
        tipo: { type: String },
        detalle: { type: String },
        url: { type: String },     // URL original de PJN (puede expirar)
        link: { type: String },    // alias usado por algunos scrapers, conservar por compat
        // Fojas del movimiento (columna "A FS." del portal): rango de hojas que
        // ocupa. Una sola hoja → desde === hasta. Espejo de movimiento[].fojas.
        fojas: {
            desde: { type: Number },
            hasta: { type: Number },
        },
        // Posición del movimiento dentro de su día, en el orden del portal
        // (0 = la fila que el portal muestra primero ese día). La UI y los
        // correos ordenan por (fecha desc, posicionDia asc). Lo asignan los
        // workers (conPosicionDia de reemplazo-dia.js) y el backfill
        // scripts/fojas/poblar-posicion-dia.js de pjn-workers-scraping.
        posicionDia: { type: Number },
        // Hitos procesales que marca este movimiento. Hoy: 'acumulacion' (el movimiento
        // registra la decisión de acumular la causa a otra; utils/acumulacion.js). Lo escribe
        // pjn-workers al detectarlo; el viewer puede resaltarlo. Sin default.
        hitos: { type: [String], default: undefined },

        // === PDF en S3 (Fase 1) ===
        pdfStatus: { type: String, enum: PDF_STATUSES, default: "pending", index: true },
        pdfS3Bucket: { type: String },
        pdfS3Key: { type: String },
        pdfMimeType: { type: String },
        pdfBytes: { type: Number },
        pdfDownloadedAt: { type: Date },
        pdfDownloadAttempts: { type: Number, default: 0 },
        pdfError: { type: String },

        // === Texto extraído (Fase texto — corpus de resoluciones) ===
        // El TEXTO va en la colección satélite `pjn-movement-texts` (mismo _id,
        // modelo PjnMovementText) para no engordar el working set de esta
        // colección operativa. Acá solo estado liviano + tracking.
        textoStatus: { type: String, enum: TEXTO_STATUSES, index: true },
        textoCharCount: { type: Number },
        textoMethod: { type: String },      // 'pdf-parse' | 'ocr' | 'sentencias-capturadas' | 'cache'
        textoExtractedAt: { type: Date },
        textoError: { type: String },
        // Link de tracking al doc de sentencias-capturadas cuando este movimiento
        // corresponde a una sentencia ya capturada por ese pipeline (join por url).
        sentenciaCapturadaId: { type: mongoose.Schema.Types.ObjectId },

        // === Procedencia y ciclo de vida ===
        // true si el movimiento viene de la tabla VER HISTÓRICAS del PJN.
        isHistorical: { type: Boolean, default: false },

        // Primera vez que vimos este movimiento. No cambia entre re-scrapes.
        firstSeenAt: { type: Date, default: Date.now },

        // Última vez que un scrape lo confirmó. Se actualiza incluso si no hay
        // cambios en el contenido (señal de "sigue vivo en el listado").
        lastSeenAt: { type: Date, default: Date.now },

        // De dónde vino la última vez que lo vimos (worker o source).
        scrapingSource: { type: String, enum: SCRAPING_SOURCES },

        // === Cédula (solo movimientos que son notificaciones) ===
        // Registro único de la cédula. Cada dueño escribe SOLO su sub-bloque con
        // $set punteado ("cedula.recepcion.x"), nunca el bloque entero:
        //   documento — pjn-rag-cedulas (pjn-rag-workers): ficha leída del PDF
        //               (numero, emisor, instrumento, fechaEmision, fechaResolucion,
        //               tribunal, oficina, firmante, expediente, destinatarios[]
        //               con cuit si el domicilio es electrónico, resolucion,
        //               adjuntosRemitidos, version, at). Detalle completo en rs0
        //               rag-movement-docs (mismo _id).
        //   resultado — pjn-rag-cedulas-diligenciadas: cédulas en papel (resultado,
        //               modalidad, fechaNotificacion del dorso, fuente, movementId).
        //   recepcion — bandeja de notificaciones del PJN (pjn-mis-causas,
        //               plazosBandeja): fecha exacta y destinatarios con CUIT, y
        //               qué usuarios/credenciales la recibieron.
        //   plazo     — plazos-worker-usuarios: referencia al plazo calculado.
        // documento/resultado son Mixed para que su dueño los evolucione sin
        // tocar este esquema.
        cedula: {
            type: new mongoose.Schema(
                {
                    documento: { type: mongoose.Schema.Types.Mixed },
                    resultado: { type: mongoose.Schema.Types.Mixed },
                    recepcion: {
                        type: new mongoose.Schema(
                            {
                                numeroCedula: String,
                                fechaNotificacion: Date, // instante exacto (portal)
                                destinatarios: [{ _id: false, cuit: String, nombre: String, tipo: String }],
                                userIds: [mongoose.Schema.Types.ObjectId],
                                credentialsIds: [mongoose.Schema.Types.ObjectId],
                                notificationIds: [mongoose.Schema.Types.ObjectId],
                                at: Date,
                            },
                            { _id: false }
                        ),
                    },
                    plazo: {
                        type: new mongoose.Schema(
                            {
                                plazoNotificacionId: mongoose.Schema.Types.ObjectId,
                                estado: String, // processingStatus del plazo
                                fuente: String, // 'texto' | 'norma'
                                vencimiento: String, // 'YYYY-MM-DD'
                                at: Date,
                            },
                            { _id: false }
                        ),
                    },
                },
                { _id: false }
            ),
            default: undefined,
        },

        // === Vínculos entre movimientos de la misma causa ===
        // Los escribe pjn-rag-workers (grafo de vínculos, 25/10/2026) y los lee el
        // MCP (la-mcp-server) y, más adelante, plazos y el front. Se escriben en los
        // DOS movimientos (relación directa e inversa), sin repetir dentro del mismo
        // documento. Cada elemento:
        //   tipo         — provee | proveido_por | responde | respondido_por |
        //                  acompana | acompanado_por | parte_de | notifica | notificado_por
        //   movementId   — _id del movimiento vinculado ('<causaId>:<sourceId>')
        //   metodo       — cómo se detectó: texto | presentacion | fecha | deo_numero | entidad_fecha
        //   confianza    — 0–1
        //   version      — versión del vinculador que lo escribió
        //   fecha, tipoMovimiento, detalle (≤120) — denormalizados del movimiento vinculado
        //   presentacion — ISO 'YYYY-MM-DDTHH:mm' del sello [Presentado] (vínculos de escritos)
        //   parte        — { n, de } cuando el documento es una parte de un grupo
        // Mixed para que su dueño lo evolucione sin tocar este esquema; detalle del
        // contrato en la-infra-docs runbooks/rag-por-causa-evaluacion-integral-2026-10-25.md §7.2.
        vinculos: { type: [mongoose.Schema.Types.Mixed], default: undefined },
    },
    {
        collection: "pjn-movements",
        timestamps: true,
        _id: false, // _id es string custom, no ObjectId auto
    }
);

// Índices compuestos
// Listado de movimientos de una causa, orden cronológico descendente.
schema.index({ causaId: 1, fecha: -1 });
// Orden del portal dentro del día (listado de la UI y del correo).
schema.index({ causaId: 1, fecha: -1, posicionDia: 1 });
// Hard guarantee de unicidad por causa+sourceId. El _id ya es único por
// construcción ("causaId:sourceId"), pero este índice deja explícita la
// invariante y permite queries por sourceId aislado.
schema.index({ causaId: 1, sourceId: 1 }, { unique: true });
// Queries cross-causa por fuero+fecha (notification coordinator, etc.).
schema.index({ fuero: 1, fecha: -1 });
// «N sin ver» del listado de carpetas del hub (folderNovedadesService.enriquecerListado): movimientos de un
// lote de causas dados de alta después de la última apertura. Sin este índice leía todos los movimientos de
// esas causas (162.792 para un estudio de 442 carpetas) en cada apertura del listado. Creado en producción
// el 21/12/2026 con este mismo nombre.
schema.index({ causaId: 1, firstSeenAt: 1 });

module.exports = mongoose.models.PjnMovement || mongoose.model("PjnMovement", schema);