import { useEffect, useId, useState, type FormEvent } from "react";
import type { ClarificationOption } from "@kataku/shared-types";
import "./clarification-card.css";

export type ClarificationCardProps = {
  question: string;
  options?: ClarificationOption[];
  allowCustom?: boolean;
  backgroundKey: string;
  status?: "pending" | "answered" | "skipped";
  answer?: string;
  disabled?: boolean;
  onSubmit: (answer: string) => void;
  onSkip: () => void;
};

type ClarificationDraft = { choice: string; customAnswer: string };

function readDraft(storageKey: string, optionCount: number, allowCustom: boolean): ClarificationDraft | null {
  const stored = window.sessionStorage.getItem(storageKey);
  if (!stored) return null;
  try {
    const draft = JSON.parse(stored) as Partial<ClarificationDraft>;
    const optionIndex = /^option-(\d+)$/.exec(draft.choice ?? "");
    const validChoice =
      (draft.choice === "custom" && allowCustom) ||
      (optionIndex !== null && Number(optionIndex[1]) < optionCount);
    if (validChoice && typeof draft.customAnswer === "string") {
      return { choice: draft.choice!, customAnswer: draft.customAnswer.slice(0, 4000) };
    }
  } catch {
    // Discard malformed session-only form data and show a clean question.
  }
  window.sessionStorage.removeItem(storageKey);
  return null;
}

export default function ClarificationCard({
  question,
  options = [],
  allowCustom = false,
  backgroundKey,
  status = "pending",
  answer,
  disabled = false,
  onSubmit,
  onSkip,
}: ClarificationCardProps) {
  const instanceId = useId();
  const backgroundStorageKey = `kataku:clarification-background:${backgroundKey}`;
  const draftStorageKey = `kataku:clarification-draft:${backgroundKey}`;
  const initialOptionIndex = options.findIndex((option) => option.label === answer);
  const [savedDraft] = useState(() =>
    status === "pending" ? readDraft(draftStorageKey, options.length, allowCustom) : null,
  );
  const [background, setBackground] = useState(
    () => window.sessionStorage.getItem(backgroundStorageKey) === "true",
  );
  const [choice, setChoice] = useState(
    savedDraft?.choice ?? (initialOptionIndex >= 0 ? `option-${initialOptionIndex}` : answer ? "custom" : ""),
  );
  const [customAnswer, setCustomAnswer] = useState(
    savedDraft?.customAnswer ?? (answer && !options.some((option) => option.label === answer) ? answer : ""),
  );
  const pending = status === "pending";
  const customEnabled = allowCustom;

  useEffect(() => {
    if (background && pending) window.sessionStorage.setItem(backgroundStorageKey, "true");
    else window.sessionStorage.removeItem(backgroundStorageKey);
  }, [background, backgroundStorageKey, pending]);

  useEffect(() => {
    if (pending) window.sessionStorage.setItem(draftStorageKey, JSON.stringify({ choice, customAnswer }));
    else window.sessionStorage.removeItem(draftStorageKey);
  }, [choice, customAnswer, draftStorageKey, pending]);

  function clearBackground() {
    setBackground(false);
    window.sessionStorage.removeItem(backgroundStorageKey);
  }

  function clearDraft() {
    window.sessionStorage.removeItem(draftStorageKey);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !pending || background) return;
    const value =
      choice === "custom" ? customAnswer.trim() : options[Number(choice.slice(7))]?.label ?? "";
    if (value) {
      clearBackground();
      clearDraft();
      onSubmit(value);
    }
  }

  return (
    <section
      className={`kataku-clarification${pending ? " is-pending" : ` is-${status}`}`}
      aria-labelledby={`${instanceId}-question`}
    >
      <div className="kataku-clarification-main">
        <h3 id={`${instanceId}-question`}>{question}</h3>
        {!pending ? (
          <div className="kataku-clarification-result" role="status">
            <span>{status === "answered" ? "Jawaban" : "Dilewati"}</span>
            {status === "answered" && answer && <p>{answer}</p>}
          </div>
        ) : (
          <form onSubmit={submit}>
            {background ? (
              <div className="kataku-clarification-background-status" role="status">
                <strong>Menunggu jawaban di latar belakang</strong>
                <p>Pekerjaan tetap menunggu sampai Anda menjawab.</p>
              </div>
            ) : (
              <fieldset disabled={disabled}>
                <legend className="visually-hidden">Pilih jawaban</legend>
                {options.map((option, index) => (
                  <label className="kataku-clarification-option" key={`${option.label}-${index}`}>
                    <input
                      type="radio"
                      name={`${instanceId}-answer`}
                      value={`option-${index}`}
                      checked={choice === `option-${index}`}
                      onChange={() => setChoice(`option-${index}`)}
                    />
                    <span className="kataku-clarification-option-copy">
                      <span>{option.label}</span>
                      {option.description && <span className="kataku-clarification-option-description">{option.description}</span>}
                    </span>
                  </label>
                ))}
                {customEnabled && (
                  <div className="kataku-clarification-custom">
                    <label className="kataku-clarification-option">
                      <input
                        type="radio"
                        name={`${instanceId}-answer`}
                        value="custom"
                        checked={choice === "custom"}
                        onChange={() => setChoice("custom")}
                      />
                      <span className="visually-hidden">Tulis jawaban sendiri</span>
                    </label>
                    <label className="visually-hidden" htmlFor={`${instanceId}-custom-input`}>
                      Jawaban Anda
                    </label>
                    <input
                      id={`${instanceId}-custom-input`}
                      className="kataku-clarification-input"
                      type="text"
                      value={customAnswer}
                      maxLength={4000}
                      onFocus={() => setChoice("custom")}
                      onChange={(event) => {
                        setCustomAnswer(event.currentTarget.value);
                        setChoice("custom");
                      }}
                      placeholder="Tulis jawaban Anda sendiri"
                      disabled={disabled}
                    />
                  </div>
                )}
              </fieldset>
            )}
            <div className="kataku-clarification-actions">
              <div className="kataku-clarification-footer-note">
                <label className="kataku-clarification-background-toggle">
                  <input
                    type="checkbox"
                    checked={background}
                    disabled={disabled}
                    onChange={(event) => setBackground(event.currentTarget.checked)}
                  />
                  <span>Bekerja di latar belakang</span>
                </label>
                {!background && <p className="kataku-clarification-skip-note">Lewati akan menghentikan pekerjaan ini.</p>}
              </div>
              {!background && (
                <>
                  <button
                    type="button"
                    className="ghost small kataku-clarification-skip"
                    disabled={disabled}
                    onClick={() => {
                      clearBackground();
                      clearDraft();
                      onSkip();
                    }}
                  >
                    Lewati
                  </button>
                  <button
                    type="submit"
                    className="kataku-clarification-submit"
                    disabled={
                      disabled ||
                      (choice === "custom"
                        ? !customEnabled || !customAnswer.trim()
                        : !choice.startsWith("option-") || !options[Number(choice.slice(7))]?.label)
                    }
                  >
                    Kirim
                  </button>
                </>
              )}
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
