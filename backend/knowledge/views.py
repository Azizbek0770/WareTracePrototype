"""
Knowledge Intelligence (RAG) API views.
"""
from __future__ import annotations

from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from core.auth import IsAuthenticatedOperator, get_active_session
from core.exceptions import WaretraceApiError
from knowledge.rag_chunker import LOCAL_EMBEDDING_DIM, LOCAL_EMBEDDING_MODEL
from knowledge.rag_service import (
    get_rag_provider_state,
    ingest_knowledge_document,
    list_knowledge_documents,
    query_knowledge_base,
    reindex_knowledge_document,
)
from warehouse.seed import seed_if_empty
from warehouse.services import load_warehouse_bundle


class KnowledgeDocumentListCreateView(APIView):
    def get_permissions(self):
        if self.request.method == "POST":
            return [IsAuthenticatedOperator()]
        return []

    def get(self, _request: Request) -> Response:
        seed_if_empty()
        return Response(
            {
                "documents": list_knowledge_documents(),
                "provider": get_rag_provider_state(),
                "embeddingModel": LOCAL_EMBEDDING_MODEL,
                "embeddingDim": LOCAL_EMBEDDING_DIM,
            }
        )

    def post(self, request: Request) -> Response:
        session = get_active_session(request)
        assert session is not None
        body = request.data if isinstance(request.data, dict) else {}
        filename = body.get("filename")
        content = body.get("content")
        if not filename or not content:
            raise WaretraceApiError("filename and document content are required.", status_code=400)

        result = ingest_knowledge_document(
            title=str(body.get("title") or filename),
            filename=str(filename),
            category=str(body.get("category") or "Warehouse SOP"),
            mime_type=str(body.get("mimeType") or "text/markdown"),
            content=str(content),
            is_base64=bool(body.get("isBase64")),
            uploaded_by=session.actor,
        )
        if result["ok"]:
            return Response(result["document"], status=result["status"])
        return Response(
            {"error": result["error"], "document": result.get("document")},
            status=result["status"],
        )


class KnowledgeDocumentReindexView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def post(self, _request: Request, doc_id: str) -> Response:
        result = reindex_knowledge_document(doc_id)
        if result["ok"]:
            return Response(result["document"], status=result["status"])
        return Response({"error": result["error"]}, status=result["status"])


class KnowledgeQueryView(APIView):
    def post(self, request: Request) -> Response:
        seed_if_empty()
        body = request.data if isinstance(request.data, dict) else {}
        question = str(body.get("question") or "").strip()
        if not question:
            raise WaretraceApiError(
                "Enter a procedural question to search indexed warehouse SOPs.",
                status_code=400,
            )
        result = query_knowledge_base(question, None)
        return Response(result)


class KnowledgeExplainFindingView(APIView):
    def post(self, request: Request) -> Response:
        body = request.data if isinstance(request.data, dict) else {}
        finding_id = str(body.get("findingId") or "").strip()
        warehouse_id = str(body.get("warehouseId") or "").strip() or "wh-rix-demo-0001"
        bundle = load_warehouse_bundle(warehouse_id)
        finding = next((f for f in bundle["findings"] if f["id"] == finding_id), None) if bundle else None
        if not finding:
            raise WaretraceApiError(f'Finding "{finding_id}" not found.', status_code=404)

        disc = finding["discrepancy"] if finding["discrepancy"] is not None else "unknown"
        question = (
            f"Explain the standard investigation procedure for {finding['findingType']} discrepancy "
            f"of {disc} units of {finding['skuCode']} at bin {finding['binCode']} observed via {finding['source']}."
        )
        result = query_knowledge_base(question, finding)
        return Response(result)
