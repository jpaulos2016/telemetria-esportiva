import { useEffect, useState } from "react";
import { Check, Copy, Download, X } from "lucide-react";

interface DebianExportModalProps {
  open: boolean;
  onClose: () => void;
}

type ExportTab = "app_py" | "setup" | "systemd";

interface BundleData {
  appPy: string;
  setupGuide: string;
  systemdUnit: string;
}

export function DebianExportModal({ open, onClose }: DebianExportModalProps) {
  const [tab, setTab] = useState<ExportTab>("setup");
  const [bundle, setBundle] = useState<BundleData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || bundle) return;
    fetch("/api/export/debian-bundle")
      .then((res) => {
        if (!res.ok) throw new Error("Falha ao carregar o pacote Debian 13.");
        return res.json();
      })
      .then((json: BundleData) => setBundle(json))
      .catch((err) => setError(err instanceof Error ? err.message : "Erro ao carregar."));
  }, [open, bundle]);

  if (!open) return null;

  const activeText =
    tab === "app_py"
      ? bundle?.appPy ?? ""
      : tab === "systemd"
      ? bundle?.systemdUnit ?? ""
      : bundle?.setupGuide ?? "";

  async function handleCopy() {
    if (!activeText) return;
    try {
      await navigator.clipboard.writeText(activeText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="debian-modal-title"
    >
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-white/10 bg-[#0d1219] shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
          <div>
            <h2
              id="debian-modal-title"
              className="font-display text-lg font-bold text-slate-100"
            >
              Servidor Debian 13 — Arquivo Único app.py
            </h2>
            <p className="text-xs text-slate-400">
              FastAPI + Uvicorn + SQLite · Porta 3005 · URLs corrigidas e exclusão de rotas incluída
            </p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href="/api/export/app.py"
              download="app.py"
              className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Baixar app.py
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar janela Debian"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 border-b border-white/10 px-5 py-2.5">
          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/35 p-0.5">
            {(
              [
                { id: "setup", label: "Instalação" },
                { id: "systemd", label: "Serviço systemd" },
                { id: "app_py", label: "Código app.py" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setTab(opt.id)}
                className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  tab === opt.id
                    ? "bg-white/15 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleCopy}
            disabled={!activeText}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/15 disabled:opacity-40"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                Copiado
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                Copiar
              </>
            )}
          </button>
        </div>

        <div className="flex-1 overflow-auto bg-[#070a0f] p-5">
          {error ? (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200">
              {error}
            </div>
          ) : !bundle ? (
            <div className="h-48 animate-pulse rounded-lg bg-white/5" />
          ) : (
            <pre className="whitespace-pre font-mono text-[12px] leading-relaxed text-slate-200">
              {activeText}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
