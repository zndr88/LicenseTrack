import mimetypes
from pathlib import Path

from fastapi import HTTPException, UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.document import ProcurementDocument, ProcurementDocumentCategory
from app.models.settings import GlobalSettings
from app.models.sourcing import SourcingItem, SourcingQuoteDocument
from app.services import storage
from app.services.upload_limits import read_upload

StoredProcurementPath = tuple[str, str | None]


def _cleanup_paths(paths: list[StoredProcurementPath]) -> None:
    for path, storage_base in paths:
        try:
            storage.delete_file(path, storage_base)
        except Exception:
            pass


async def validate_invoice_file(file: UploadFile) -> tuple[bytes, str, str]:
    """Read and validate an invoice upload. Returns (content, filename, mime_type)."""
    content = await read_upload(file)
    max_bytes = settings.MAX_UPLOAD_SIZE_MB * 1024 * 1024
    if len(content) > max_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"File exceeds the maximum allowed size of {settings.MAX_UPLOAD_SIZE_MB} MB.",
        )
    allowed_extensions = {".pdf", ".png", ".jpg", ".jpeg", ".tiff", ".tif", ".webp", ".docx"}
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in allowed_extensions:
        raise HTTPException(
            status_code=422,
            detail=(f"File type '{suffix}' is not allowed. Allowed types: PDF, PNG, JPG, TIFF, WEBP, DOCX."),
        )
    mime_type = (file.content_type or "").split(";")[0].strip()
    if not mime_type:
        mime_type = mimetypes.guess_type(file.filename or "")[0] or "application/octet-stream"
    return content, file.filename or "invoice", mime_type


async def write_invoice_procurement_document(
    db: AsyncSession,
    content: bytes,
    filename: str,
    mime_type: str,
    po_number: str,
    pending_order_id: int,
    user_id: int,
) -> StoredProcurementPath:
    gs_result = await db.execute(select(GlobalSettings).where(GlobalSettings.id == 1))
    gs_row = gs_result.scalar_one_or_none()
    storage_base = (gs_row.storage_path if gs_row else "") or None
    stored_path, file_size = storage.save_procurement_document_bytes(
        content,
        filename,
        "pending_order",
        pending_order_id,
        storage_base,
    )
    db.add(
        ProcurementDocument(
            po_number=po_number,
            shared_po_number=po_number.strip() or None,
            pending_order_id=pending_order_id,
            filename=stored_path,
            original_filename=filename,
            file_size=file_size,
            mime_type=mime_type,
            category=ProcurementDocumentCategory.invoice,
            uploaded_by=user_id,
        )
    )
    return stored_path, storage_base


async def copy_quote_documents_to_procurement_documents(
    db: AsyncSession,
    po_number: str,
    pending_order_id: int,
    request_ids: list[int],
    user_id: int | None,
) -> list[StoredProcurementPath]:
    gs_result = await db.execute(select(GlobalSettings).where(GlobalSettings.id == 1))
    gs_row = gs_result.scalar_one_or_none()
    storage_base = (gs_row.storage_path if gs_row else "") or None

    request_ids = sorted(set(request_ids))
    quote_result = await db.execute(
        select(SourcingQuoteDocument).where(SourcingQuoteDocument.sourcing_request_id.in_(request_ids))
    )
    existing_result = await db.execute(
        select(ProcurementDocument).where(
            ProcurementDocument.pending_order_id == pending_order_id,
        )
    )
    existing_by_source_id = {
        doc.source_sourcing_quote_document_id: doc
        for doc in existing_result.scalars().all()
        if doc.source_sourcing_quote_document_id is not None
    }

    stored_paths: list[StoredProcurementPath] = []
    order_item_ids = set(
        (await db.execute(select(SourcingItem.id).where(SourcingItem.pending_order_id == pending_order_id)))
        .scalars()
        .all()
    )
    try:
        for quote_doc in quote_result.scalars().all():
            if (
                quote_doc.target_sourcing_item_id is not None
                and quote_doc.target_sourcing_item_id not in order_item_ids
            ):
                continue
            existing_doc = existing_by_source_id.get(quote_doc.id)
            if (
                existing_doc is not None
                and storage.get_file_path(
                    existing_doc.filename,
                    storage_base,
                ).exists()
            ):
                continue
            source_path = storage.get_file_path(quote_doc.filename, storage_base)
            if not source_path.exists():
                raise RuntimeError(
                    f"Source quote document {quote_doc.id} is missing from storage; evidence transfer requires review"
                )
            stored_path, file_size = storage.save_procurement_document_bytes(
                source_path.read_bytes(),
                quote_doc.original_filename,
                "pending_order",
                pending_order_id,
                storage_base,
            )
            if existing_doc is None:
                db.add(
                    ProcurementDocument(
                        po_number=po_number,
                        pending_order_id=pending_order_id,
                        filename=stored_path,
                        original_filename=quote_doc.original_filename,
                        file_size=file_size,
                        mime_type=quote_doc.mime_type,
                        category=ProcurementDocumentCategory(quote_doc.category or "quote"),
                        target_sourcing_item_id=quote_doc.target_sourcing_item_id,
                        shared_po_number=(po_number.strip() or None) if quote_doc.shared_upload else None,
                        source_sourcing_quote_document_id=quote_doc.id,
                        uploaded_by=user_id,
                    )
                )
            else:
                existing_doc.filename = stored_path
                existing_doc.original_filename = quote_doc.original_filename
                existing_doc.file_size = file_size
                existing_doc.mime_type = quote_doc.mime_type
            stored_paths.append((stored_path, storage_base))
        await db.commit()
        return stored_paths
    except Exception:
        await db.rollback()
        _cleanup_paths(stored_paths)
        raise


INVOICE_MISSING_DETAIL = (
    "Required invoice evidence is missing. Upload the invoice on the pending order, then retry the evidence transfer."
)


async def require_invoice_evidence(db: AsyncSession, pending_order_id: int) -> None:
    gs_result = await db.execute(select(GlobalSettings).where(GlobalSettings.id == 1))
    gs_row = gs_result.scalar_one_or_none()
    storage_base = (gs_row.storage_path if gs_row else "") or None
    result = await db.execute(
        select(ProcurementDocument).where(
            ProcurementDocument.pending_order_id == pending_order_id,
            ProcurementDocument.category == ProcurementDocumentCategory.invoice,
            ProcurementDocument.target_sourcing_item_id.is_(None),
        )
    )
    documents = result.scalars().all()
    if not documents or not any(storage.get_file_path(doc.filename, storage_base).exists() for doc in documents):
        raise RuntimeError(INVOICE_MISSING_DETAIL)
