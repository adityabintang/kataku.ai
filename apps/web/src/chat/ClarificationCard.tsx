import { useId, useState, type FormEvent } from "react";
import type { ClarificationOption } from "@kataku/shared-types";
import "./clarification-card.css";

export type ClarificationCardProps = {
  question: string;
  options?: ClarificationOption[];
  allowCustom?: boolean;
  status?: "pending" | "answered" | "skipped";
  answer?: string;
  disabled?: boolean;
  onSubmit: (answer: string) => void;
  onSkip: () => void;
};

export default function ClarificationCard({
  question,
  options = [],
  allowCustom = false,
  status = "pending",
  answer,
  disabled = false,
  onSubmit,
  onSkip,
}: ClarificationCardProps) {
  const instanceId = useId();
  const initialOptionIndex = options.findIndex((option) => option.label === answer);
  const [choice, setChoice] = useState(
    initialOptionIndex >= 0 ? `option-${initialOptionIndex}` : answer ? "custom" : "",
  );
  const [customAnswer, setCustomAnswer] = useState(
    answer && !options.some((option) => option.label === answer) ? answer : "",
  );
  const pending = status === "pending";
  const customEnabled = allowCustom;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !pending) return;
    const value =
      choice === "custom" ? customAnswer.trim() : options[Number(choice.slice(7))]?.label ?? "";
    if (value) onSubmit(value);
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
                    <span className="kataku-clarification-option-copy">Tulis jawaban sendiri</span>
                  </label>
                  <label className="kataku-clarification-input-label" htmlFor={`${instanceId}-custom-input`}>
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
            <p className="kataku-clarification-skip-note">
              Lewati akan menghentikan pekerjaan ini.
            </p>
            <div className="kataku-clarification-actions">
              <button
                type="button"
                className="ghost small kataku-clarification-skip"
                disabled={disabled}
                onClick={onSkip}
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
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
