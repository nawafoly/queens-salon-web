import { useEffect, useState } from "react";

type Props = {
  value: string;
  min: string;
  max: string;
  onChange: (value: string) => void;
};

const pad = (n: number) => String(n).padStart(2, "0");

function displayDate(value: string) {
  const parts = value.split("-");
  return parts.length === 3
    ? `${parts[2]}/${parts[1]}/${parts[0]}`
    : "";
}

function parseDate(value: string) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);

  if (!match) return "";

  const [, day, month, year] = match;
  const date = new Date(Date.UTC(+year, +month - 1, +day));

  if (
    date.getUTCFullYear() !== +year ||
    date.getUTCMonth() !== +month - 1 ||
    date.getUTCDate() !== +day
  ) return "";

  return `${year}-${month}-${day}`;
}

export default function HistoricalPaymentDateField({
  value,
  min,
  max,
  onChange,
}: Props) {
  const [manual, setManual] = useState(displayDate(value));
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);

  const initial = value || max;
  const [year, setYear] = useState(Number(initial.slice(0, 4)));
  const [month, setMonth] = useState(Number(initial.slice(5, 7)) - 1);

  useEffect(() => {
    if (value) {
      setManual(displayDate(value));
      setError(false);
    }
  }, [value]);

  const monthName = new Intl.DateTimeFormat("en-GB", {
    month: "long",
    year: "numeric",
    calendar: "gregory",
    numberingSystem: "latn",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month, 1)));

  const firstDay = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

  const inRange = (date: string) =>
    Boolean(date) && date >= min && date <= max;

  function changeMonth(offset: number) {
    const next = new Date(Date.UTC(year, month + offset, 1));
    setYear(next.getUTCFullYear());
    setMonth(next.getUTCMonth());
  }

  function changeManual(raw: string) {
    const normalized = raw
      .replace(/[\u0660-\u0669]/g, (c) =>
        String(c.charCodeAt(0) - 0x0660))
      .replace(/[\u06f0-\u06f9]/g, (c) =>
        String(c.charCodeAt(0) - 0x06f0));

    const digits = normalized.replace(/\D/g, "").slice(0, 8);

    const formatted = [
      digits.slice(0, 2),
      digits.slice(2, 4),
      digits.slice(4, 8),
    ].filter(Boolean).join("/");

    setManual(formatted);

    const parsed = parseDate(formatted);
    const valid = inRange(parsed);

    setError(digits.length === 8 && !valid);
    onChange(valid ? parsed : "");
  }

  return (
    <div className="payroll-date-field" dir="ltr" lang="en-GB">
      <div className="payroll-date-input-row">
        <input
          type="text"
          inputMode="numeric"
          placeholder="DD/MM/YYYY"
          aria-label="Payment date (DD/MM/YYYY)"
          aria-invalid={error}
          value={manual}
          maxLength={10}
          onChange={(event) => changeManual(event.target.value)}
        />

        <button
          type="button"
          className="payroll-calendar-trigger"
          aria-label="Open calendar"
          aria-expanded={open}
          onClick={() => {
            if (!open && value) {
              setYear(Number(value.slice(0, 4)));
              setMonth(Number(value.slice(5, 7)) - 1);
            }
            setOpen(!open);
          }}
        >
          <svg
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
          >
            <rect x="3" y="5" width="18" height="16" rx="3" />
            <path d="M16 3v4M8 3v4M3 10h18" />
          </svg>
          Calendar
        </button>
      </div>

      {error && (
        <small role="alert" className="payroll-date-error">
          Enter a valid date within the allowed period.
        </small>
      )}

      {open && (
        <div className="payroll-calendar-panel">
          <div className="payroll-calendar-heading">
            <button
              type="button"
              aria-label="Previous month"
              onClick={() => changeMonth(-1)}
            >
              {"<"}
            </button>

            <strong>{monthName}</strong>

            <button
              type="button"
              aria-label="Next month"
              onClick={() => changeMonth(1)}
            >
              {">"}
            </button>
          </div>

          <div className="payroll-calendar-grid">
            {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((day) => (
              <span key={day} className="payroll-calendar-weekday">
                {day}
              </span>
            ))}

            {Array.from({ length: firstDay }, (_, index) => (
              <span key={`empty-${index}`} />
            ))}

            {Array.from({ length: days }, (_, index) => {
              const day = index + 1;
              const iso = `${year}-${pad(month + 1)}-${pad(day)}`;

              return (
                <button
                  key={iso}
                  type="button"
                  disabled={!inRange(iso)}
                  className={value === iso ? "is-selected" : ""}
                  aria-pressed={value === iso}
                  aria-label={displayDate(iso)}
                  onClick={() => {
                    setManual(displayDate(iso));
                    setError(false);
                    onChange(iso);
                    setOpen(false);
                  }}
                >
                  {day}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}