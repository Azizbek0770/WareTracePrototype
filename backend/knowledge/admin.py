"""Django Admin configuration for isolated SOP Knowledge Base documents, chunks, and queries."""
from __future__ import annotations

from django.contrib import admin

from knowledge.models import KbChunk, KbDocument, KbQuery


@admin.register(KbDocument)
class KbDocumentAdmin(admin.ModelAdmin):
    list_display = ("id", "title", "filename", "category", "status", "chunk_count", "embedding_model", "uploaded_by", "created_at")
    list_filter = ("status", "category", "mime_type")
    search_fields = ("id", "title", "filename", "content_hash")


@admin.register(KbChunk)
class KbChunkAdmin(admin.ModelAdmin):
    list_display = ("id", "document", "chunk_index", "section_heading", "line_start", "line_end", "embedding_model")
    list_filter = ("document",)
    search_fields = ("id", "section_heading", "content")
    raw_id_fields = ("document",)


@admin.register(KbQuery)
class KbQueryAdmin(admin.ModelAdmin):
    list_display = ("id", "question", "mode", "model_used", "insufficient_evidence", "citation_count", "created_at")
    list_filter = ("mode", "insufficient_evidence")
    search_fields = ("id", "question")
