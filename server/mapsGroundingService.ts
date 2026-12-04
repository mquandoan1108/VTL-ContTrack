import { GoogleGenAI } from '@google/genai';
import type { GroundingPlaceLink, PlaceGroundingResponse } from '../src/types/fleet.js';

let aiClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY chưa được cấu hình trên máy chủ.');
  }
  if (!aiClient) {
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return aiClient;
}

export async function lookupVehiclePlaceContext(params: {
  bks: string;
  lat: number;
  lng: number;
  address?: string | null;
}): Promise<PlaceGroundingResponse> {
  const { bks, lat, lng, address } = params;
  const ai = getAiClient();

  const prompt = [
    `Xe container BKS ${bks} đang ở tọa độ GPS (${lat.toFixed(6)}, ${lng.toFixed(6)})`,
    address ? `với địa chỉ ghi nhận từ thiết bị: "${address}".` : '.',
    'Hãy xác định bằng dữ liệu Google Maps: khu vực/tỉnh thành hiện tại, tuyến quốc lộ hoặc cao tốc gần nhất, và liệt kê 3-5 địa điểm hậu cần quan trọng lân cận (cảng biển/cảng cạn ICD, khu công nghiệp, trạm dừng nghỉ hoặc cây xăng lớn cho xe đầu kéo container) kèm khoảng cách ước lượng. Trả lời ngắn gọn bằng tiếng Việt.',
  ].join(' ');

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      tools: [{ googleMaps: {} }],
      toolConfig: {
        retrievalConfig: {
          latLng: {
            latitude: lat,
            longitude: lng,
          },
        },
      },
    },
  });

  const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const places: GroundingPlaceLink[] = [];
  const seenUris = new Set<string>();

  for (const chunk of chunks as any[]) {
    const maps = chunk?.maps;
    if (maps?.uri && !seenUris.has(maps.uri)) {
      seenUris.add(maps.uri);
      const snippets: string[] = Array.isArray(maps?.placeAnswerSources?.reviewSnippets)
        ? maps.placeAnswerSources.reviewSnippets
            .map((s: any) => (typeof s === 'string' ? s : s?.content || s?.text || ''))
            .filter(Boolean)
        : [];
      places.push({
        title: String(maps.title || 'Địa điểm trên Google Maps'),
        uri: String(maps.uri),
        reviewSnippets: snippets,
      });
    }
  }

  return {
    bks,
    lat,
    lng,
    summaryMarkdown: (response.text ?? 'Không có thông tin khu vực từ Google Maps.').trim(),
    places,
  };
}
