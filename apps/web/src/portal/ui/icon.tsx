/** Значок Phosphor, как `UI.icon` прототипа (js/ui.js): `<i class="ph ph-{name}" aria-hidden="true">`. */
export function Icon({ name, className }: { name: string; className?: string }) {
  return <i className={className ? `ph ph-${name} ${className}` : `ph ph-${name}`} aria-hidden="true" />;
}
