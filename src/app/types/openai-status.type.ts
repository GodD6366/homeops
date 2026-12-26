export interface OpenAiStatusIncident {
  id: string;
  title: string;
  url: string;
  status: string;
  isResolved: boolean;
  publishedAt: number;
  summary: string;
}

export interface OpenAiStatus {
  ok: boolean;
  checkedAt: number;
  lastSuccessAt: number | null;
  incidents: OpenAiStatusIncident[];
  error: string | null;
}
