import { useEffect, useMemo, useState } from 'react';
import { allZones, parseZone, zoneLabel } from '../lib/timezone';

/**
 * A searchable IANA zone picker (text field + the browser's suggestion list). With `autoLabel` it
 * also offers the automatic choice. Commits on Enter, on blur or on picking a suggestion; an entry
 * that is no zone falls back to the current value.
 */
export function TimeZoneField({
  id,
  value,
  auto = false,
  autoLabel,
  label,
  onChange,
}: {
  id: string;
  value: string | null;
  auto?: boolean;
  autoLabel?: string;
  label: string;
  onChange: (zone: string) => void;
}) {
  const zones = useMemo(() => allZones(), []);
  const options = useMemo(() => zones.map((z) => ({ z, label: zoneLabel(z) })), [zones]);
  const shown = auto && autoLabel ? autoLabel : (value ?? '');
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = (raw = text) => {
    const z = parseZone(raw, zones, autoLabel);
    if (!z) return setText(shown);
    if (z !== (auto && autoLabel ? 'auto' : value)) onChange(z);
  };
  return (
    <>
      <input
        id={id}
        className="field tz-field"
        list={`${id}-zones`}
        value={text}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setText(e.target.value);
          // Picking a suggestion fills the whole value at once: take it right away.
          if (parseZone(e.target.value, zones, autoLabel) && (e.nativeEvent as InputEvent).inputType !== 'insertText') commit(e.target.value);
        }}
        onBlur={() => commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
      />
      <datalist id={`${id}-zones`}>
        {autoLabel && <option value={autoLabel} />}
        {options.map((o) => (
          <option key={o.z} value={o.z} label={o.label} />
        ))}
      </datalist>
    </>
  );
}
