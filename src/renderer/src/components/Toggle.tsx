interface Props {
  on: boolean;
  onChange: (on: boolean) => void;
  label: string;
  disabled?: boolean;
  title?: string;
}

/** A switch. `label` names it for assistive tech; visible text sits beside it. */
export default function Toggle({ on, onChange, label, disabled, title }: Props) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={title}
      disabled={disabled}
      className={on ? "tg on" : "tg"}
      onClick={() => onChange(!on)}
    />
  );
}
