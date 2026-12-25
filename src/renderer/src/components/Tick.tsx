import { Check } from "lucide-react";

interface Props {
  done: boolean;
  onChange: (done: boolean) => void;
  /** what is ticked, for assistive tech: the item's own words */
  label: string;
}

/** An action item's checkbox. */
export default function Tick({ done, onChange, label }: Props) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={done}
      aria-label={label}
      title={done ? "Mark as open" : "Mark as done"}
      className={done ? "chk on" : "chk"}
      onClick={() => onChange(!done)}
    >
      <Check size={11} strokeWidth={3} aria-hidden="true" />
    </button>
  );
}
