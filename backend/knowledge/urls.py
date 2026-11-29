from django.urls import path

from knowledge.views import (
    KnowledgeDocumentListCreateView,
    KnowledgeDocumentReindexView,
    KnowledgeExplainFindingView,
    KnowledgeQueryView,
)

urlpatterns = [
    path("knowledge/documents", KnowledgeDocumentListCreateView.as_view(), name="kb-documents"),
    path("knowledge/documents/<str:doc_id>/reindex", KnowledgeDocumentReindexView.as_view(), name="kb-reindex"),
    path("knowledge/query", KnowledgeQueryView.as_view(), name="kb-query"),
    path("knowledge/explain-finding", KnowledgeExplainFindingView.as_view(), name="kb-explain-finding"),
]
