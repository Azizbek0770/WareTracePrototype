"""
Isolated Knowledge Base documents, line-numbered vector chunks, and query provenance log.
"""
from __future__ import annotations

from django.db import models


class KbDocument(models.Model):
    STATUSES = [
        ("UPLOADED", "Uploaded"),
        ("PROCESSING", "Processing"),
        ("INDEXED", "Indexed"),
        ("FAILED", "Failed"),
    ]

    id = models.CharField(primary_key=True, max_length=64)
    title = models.CharField(max_length=255)
    filename = models.CharField(max_length=255)
    category = models.CharField(max_length=128)
    mime_type = models.CharField(max_length=128)
    size_bytes = models.IntegerField()
    content_hash = models.CharField(max_length=128, unique=True)
    raw_content = models.TextField(blank=True)
    status = models.CharField(max_length=24, choices=STATUSES)
    chunk_count = models.IntegerField(default=0)
    embedding_model = models.CharField(max_length=128)
    embedding_dim = models.IntegerField()
    error_message = models.TextField(null=True, blank=True)
    uploaded_by = models.CharField(max_length=128)
    created_at = models.DateTimeField()
    indexed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "kb_documents"
        ordering = ["-created_at"]


class KbChunk(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    document = models.ForeignKey(KbDocument, on_delete=models.CASCADE, db_column="document_id", related_name="chunks")
    chunk_index = models.IntegerField()
    section_heading = models.CharField(max_length=255)
    line_start = models.IntegerField()
    line_end = models.IntegerField()
    content = models.TextField()
    embedding_json = models.JSONField(default=list)
    embedding_model = models.CharField(max_length=128)
    embedding_dim = models.IntegerField()

    class Meta:
        db_table = "kb_chunks"
        ordering = ["chunk_index"]


class KbQuery(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    question = models.TextField()
    mode = models.CharField(max_length=32)
    model_used = models.CharField(max_length=128, null=True, blank=True)
    insufficient_evidence = models.BooleanField(default=False)
    citation_count = models.IntegerField(default=0)
    created_at = models.DateTimeField()

    class Meta:
        db_table = "kb_queries"
        ordering = ["-created_at"]
