import type { ButtonHTMLAttributes } from 'react';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'outline'; size?: 'md' | 'lg'; full?: boolean };

/** Black pill, uppercase Monument Mono. Secondary actions use TextLink instead. */
export function Button({ variant = 'primary', size = 'md', full, className = '', type = 'button', ...rest }: Props) {
  const cls = ['ark-btn ark-btn-pill ark-focusable', `ark-btn-${variant}`, size === 'lg' && 'ark-btn-lg', full && 'ark-btn-full', className];
  return <button type={type} className={cls.filter(Boolean).join(' ')} {...rest} />;
}
