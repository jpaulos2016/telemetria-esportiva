import React from "react";

interface SafeAiTextProps {
  text: string;
  className?: string;
}

function stripInlineBold(line: string): React.ReactNode {
  const parts = line.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-100">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export function SafeAiText({ text, className = "" }: SafeAiTextProps) {
  const rawLines = (text || "").split(/\r?\n/);

  return (
    <div className={`space-y-2 text-[13px] leading-relaxed text-slate-300 ${className}`}>
      {rawLines.map((raw, idx) => {
        const line = raw.trim();
        if (!line) {
          return <div key={idx} className="h-1" aria-hidden="true" />;
        }

        // Markdown heading or short section title ending with colon
        if (/^#{1,4}\s+/.test(line)) {
          const heading = line.replace(/^#{1,4}\s+/, "");
          return (
            <h4
              key={idx}
              className="pt-1 text-xs font-semibold tracking-wide text-emerald-400"
            >
              {stripInlineBold(heading)}
            </h4>
          );
        }

        if (/^[-*•]\s+/.test(line)) {
          const content = line.replace(/^[-*•]\s+/, "");
          return (
            <div key={idx} className="flex items-start gap-2 pl-0.5">
              <span className="mt-0.5 select-none font-mono text-emerald-400/90" aria-hidden="true">
                –
              </span>
              <span className="min-w-0 flex-1">{stripInlineBold(content)}</span>
            </div>
          );
        }

        if (line.endsWith(":") && line.length <= 56) {
          return (
            <h4
              key={idx}
              className="pt-1 text-xs font-semibold tracking-wide text-emerald-400"
            >
              {stripInlineBold(line)}
            </h4>
          );
        }

        return <p key={idx}>{stripInlineBold(line)}</p>;
      })}
    </div>
  );
}
