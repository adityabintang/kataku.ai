import { ChevronDown, ChevronUp, Clock } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { Clarification } from "@kataku/shared-types";

export function QuestionForm({ question, options, busy, answer }: Clarification & {
  busy: boolean;
  answer: (text: string) => void;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(true);
  const [choice, setChoice] = useState(() => options.findIndex(option => option.recommended));
  const [custom, setCustom] = useState("");
  const value = options[choice]?.label ?? custom.trim();
  const Icon = open ? ChevronUp : ChevronDown;

  return (
    <form className="agent-question" aria-labelledby={id} onSubmit={event => {
      event.preventDefault();
      if (value && !busy) answer(value);
    }}>
      <button type="button" className="question-heading" aria-expanded={open}
        aria-controls={id + "-choices"} onClick={() => setOpen(!open)}>
        <span id={id}>{question}</span><Icon size={16} aria-hidden="true" />
      </button>
      <fieldset id={id + "-choices"} hidden={!open} disabled={busy} aria-labelledby={id}>
        {options.map((option, index) => (
          <label key={option.label}>
            <input type="radio" name={id} checked={choice === index} onChange={() => setChoice(index)} />
            <span><strong>{option.label}</strong>
              {option.recommended && <small>Pilihan Kataku</small>}
              {option.description && <span className="question-description">{option.description}</span>}
            </span>
          </label>
        ))}
        <div className="question-custom">
          {!!options.length && <input type="radio" name={id} aria-label="Jawaban sendiri"
            checked={choice === -1} onChange={() => { setChoice(-1); field.current?.focus(); }} />}
          <input type="text" ref={field} maxLength={4000} value={custom}
            aria-label="Tulis jawaban" placeholder="Tulis jawaban Anda sendiri..."
            onFocus={() => setChoice(-1)}
            onChange={event => { setChoice(-1); setCustom(event.target.value); }} />
        </div>
      </fieldset>
      {open && <footer>
        <span className="question-status"><Clock size={14} aria-hidden="true" />{busy ? "Melanjutkan..." : "Menunggu jawaban"}</span>
        <button type="button" className="ghost small" disabled={busy}
          onClick={() => answer("Lewati pertanyaan ini. Lanjutkan bagian yang bisa dikerjakan tanpa keputusan ini. Jangan anggap ini sebagai persetujuan.")}>Lewati</button>
        <button type="submit" className="small" disabled={busy || !value}>{busy ? "Mengirim..." : "Kirim"}</button>
      </footer>}
    </form>
  );
}
