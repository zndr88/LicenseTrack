import mimetypes
import logging
from typing import Annotated

from fastapi import APIRouter, Depends, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import require_editor_or_admin
from app.models.document import ProcurementDocument, ProcurementDocumentCategory
from app.models.pending_order import PendingOrderStatus
from app.models.user import User
from app.models.sourcing import SourcingItem
from app.schemas.document import ProcurementDocumentResponse
from app.services import storage
from app.services.archive_mode import require_procurement_enabled
from app.services.audit_contracts import format_document_amendment_detail
from app.services.audit_service import log_event
from app.services.document_availability_service import get_document_storage_base, with_file_availability
from app.services.pending_order_service import get_pending_order_or_404
from app.services.upload_limits import read_upload

router = APIRouter(
    prefix="/api/pending-orders",
    tags=["pending-orders"],
    # Writes are refused in archive mode; reads stay open.
    dependencies=[Depends(require_procurement_enabled)],
)
logger = logging.getLogger(__name__)

DbSession = Annotated[AsyncSession, Depends(get_db)]


@router.post("/{order_id}/documents", response_model=ProcurementDocumentResponse, status_code=201)
async def upload_pending_order_document(
    order_id: int,
    request: Request,
    db: DbSession,
    file: UploadFile,
    category: ProcurementDocumentCategory = Form(ProcurementDocumentCategory.purchase_order),
    scope: str = Form("shared"),
    target_sourcing_item_id: int | None = Form(None),
    current_user: User = Depends(require_editor_or_admin),
) -> ProcurementDocumentResponse:
    order = await get_pending_order_or_404(db, order_id, include_items=False)
    if scope not in ("shared", "license"):
        raise HTTPException(status_code=422, detail="Document scope must be Shared or Single.")
    if scope == "license":
        target = await db.get(SourcingItem, target_sourcing_item_id) if target_sourcing_item_id else None
        if target is None or target.pending_order_id != order_id:
            raise HTTPException(status_code=422, detail="Select a line in this pending order for the Single document.")
    content = await read_upload(file)
    storage.validate_upload(file, content)
    await file.seek(0)

    storage_base = await storage.resolve_storage_path(db)
    stored_path, file_size = await storage.save_procurement_document_file(
        file,
        "pending_order",
        order.id,
        storage_base,
    )
    original_filename = file.filename or "purchase-order"
    mime_type = file.content_type or mimetypes.guess_type(original_filename)[0] or "application/octet-stream"
    document = ProcurementDocument(
        po_number=order.po_number,
        shared_po_number=(order.po_number.strip() or None) if scope == "shared" else None,
        target_sourcing_item_id=target_sourcing_item_id if scope == "license" else None,
        pending_order_id=order_id,
        filename=stored_path,
        original_filename=original_filename,
        file_size=file_size,
        mime_type=mime_type,
        category=category,
        uploaded_by=current_user.id,
    )
    try:
        db.add(document)
        await db.flush()
        await log_event(
            db,
            "procurement_document.uploaded",
            actor=current_user,
            ip_address=request.client.host if request.client else None,
            target_type="pending_order",
            target_id=str(order_id),
            target_label=order.po_number or order.supplier or "",
            detail=format_document_amendment_detail(
                operation="upload",
                post_conversion=order.status == PendingOrderStatus.converted,
                document_category=document.category.value,
                document_scope="pending_order",
                document_id=document.id,
                filename=original_filename,
                pending_order_id=order_id,
                po_number=order.po_number,
                actor_email=current_user.email,
            ),
        )
        await db.commit()
    except Exception:
        await db.rollback()
        try:
            storage.delete_file(stored_path, storage_base)
        except Exception:
            logger.warning("Could not clean up failed pending-order upload %s", stored_path, exc_info=True)
        raise
    await db.refresh(document)
    response = ProcurementDocumentResponse.model_validate(document)
    return with_file_availability(response, document, storage_base)


@router.get("/{order_id}/documents", response_model=list[ProcurementDocumentResponse])
async def list_pending_order_documents(
    order_id: int,
    db: DbSession,
    _editor: User = Depends(require_editor_or_admin),
) -> list[ProcurementDocumentResponse]:
    result = await db.execute(select(ProcurementDocument).where(ProcurementDocument.pending_order_id == order_id))
    storage_base = await get_document_storage_base(db)
    return [
        with_file_availability(ProcurementDocumentResponse.model_validate(doc), doc, storage_base)
        for doc in result.scalars().all()
    ]


@router.get("/documents/{document_id}/download")
async def download_pending_order_document(
    document_id: int,
    request: Request,
    db: DbSession,
    _editor: User = Depends(require_editor_or_admin),
) -> FileResponse:
    result = await db.execute(select(ProcurementDocument).where(ProcurementDocument.id == document_id))
    document = result.scalar_one_or_none()
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")
    storage_base = await get_document_storage_base(db)
    file_path = storage.require_available_file(document.filename, storage_base)
    await log_event(
        db,
        "procurement_document.downloaded",
        actor=_editor,
        ip_address=request.client.host if request.client else None,
        target_type="procurement_document",
        target_id=str(document.id),
        target_label=document.original_filename,
        detail=f"pendingOrderId={document.pending_order_id}\noutcome=success",
    )
    await db.commit()
    return FileResponse(
        path=str(file_path),
        media_type=document.mime_type,
        filename=document.original_filename,
    )


@router.delete("/documents/{document_id}", status_code=204, response_class=Response)
async def delete_pending_order_document(
    document_id: int,
    request: Request,
    db: DbSession,
    reason: str | None = Query(default=None),
    _editor: User = Depends(require_editor_or_admin),
) -> Response:
    result = await db.execute(select(ProcurementDocument).where(ProcurementDocument.id == document_id))
    document = result.scalar_one_or_none()
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")
    filename = document.filename
    original_filename = document.original_filename
    order_id = document.pending_order_id
    po_number = document.po_number
    category = document.category.value
    order = await get_pending_order_or_404(db, order_id, include_items=False) if order_id is not None else None
    storage_base = await get_document_storage_base(db)
    await db.delete(document)
    await log_event(
        db,
        "procurement_document.deleted",
        actor=_editor,
        ip_address=request.client.host if request.client else None,
        target_type="procurement_document",
        target_id=str(document_id),
        target_label=original_filename,
        detail=format_document_amendment_detail(
            operation="delete",
            post_conversion=order.status == PendingOrderStatus.converted if order else False,
            document_category=category,
            document_scope="pending_order",
            document_id=document_id,
            filename=original_filename,
            pending_order_id=order_id,
            po_number=po_number,
            actor_email=_editor.email,
            reason=reason,
        ),
    )
    await db.commit()
    try:
        storage.delete_file(filename, storage_base)
    except Exception:
        logger.warning("Could not delete stored pending-order document file %s after commit", filename, exc_info=True)
    return Response(status_code=204)
