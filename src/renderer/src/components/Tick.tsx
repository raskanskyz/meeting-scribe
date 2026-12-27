import { Check } from "lucide-react";

interface Props {
  done: boolean;
  onChange: (done: boolean) => void;
  /** what is ticked, for assistive tech: the item's own words */
  label: string;
  /** a meeting this Mac cannot edit */
  disabled?: boolean;
}

/** An action item's checkbox. */
export default function Tick({ done, onChange, label, disabled }: Props) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={done}
      aria-label={label}
      title={disabled ? "Only the person who recorded this meeting can change it" : done ? "Mark as open" : "Mark as done"}
      disabled={disabled}
      className={done ? "chk on" : "chk"}
      onClick={() => onChange(!done)}
    >
      <Check size={11} strokeWidth={3} aria-hidden="true" />
    </button>
  );
}
