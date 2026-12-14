/** 表达风格（CHAR-01）：只影响语气、长度与动作强度，不影响事实与权限规则。 */
export type PersonaStyle = 'concise' | 'warm';

export const PERSONA_STYLES: PersonaStyle[] = ['concise', 'warm'];

export const PERSONA_STYLE_LABEL: Record<PersonaStyle, string> = {
  concise: '简洁',
  warm: '温暖',
};

export function isPersonaStyle(value: unknown): value is PersonaStyle {
  return value === 'concise' || value === 'warm';
}
