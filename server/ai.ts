import { GoogleGenAI } from "@google/genai";

const MODEL_NAME = "gemini-helium";

const DEFAULT_SYSTEM_INSTRUCTION = [
  "Você é um treinador e fisiologista especialista em Mountain Bike (MTB).",
  "Responda sempre em português do Brasil, de forma objetiva, técnica e motivadora.",
  "Use títulos curtos em linha própria e tópicos diretos com hífen ('- '). Não use blocos de código nem excesso de asteriscos.",
  "Sempre cite mínima, média e máxima quando disponíveis (FC, cadência, potência estimada/medida), zonas de FC aproximadas, esforço relativo (TRIMP simplificado) e alertas claros de fadiga ou saúde quando necessário.",
].join(" ");

let cachedClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY não configurada no ambiente. Configure a chave no painel Settings > Secrets."
    );
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
  }
  return cachedClient;
}

export async function generateMtbAnalysis(
  prompt: string,
  systemInstruction?: string
): Promise<string> {
  const ai = getAiClient();
  const interaction = await ai.interactions.create({
    model: MODEL_NAME,
    input: prompt,
    system_instruction: systemInstruction || DEFAULT_SYSTEM_INSTRUCTION,
    store: false,
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error("A IA não retornou conteúdo para esta solicitação. Tente novamente.");
  }
  return text;
}
