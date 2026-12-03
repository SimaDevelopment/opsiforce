import type { Field } from './fields.ts';
import { eachKeyedField } from './form-levels.ts';

const templateVariablePattern = /\{\{\s*([^{}\s]+)\s*\}\}/g;

const alternativeSeparator = '|';

function alternativesOf(placeholder: string): string[] {
  return placeholder.split(alternativeSeparator);
}

export function templateVariablesOf(template: string): string[] {
  return [...template.matchAll(templateVariablePattern)].flatMap((match) => alternativesOf(match[1] ?? ''));
}

export function infoTemplateVariablesOf(form: readonly Field[] | undefined): string[] {
  const variables = new Set<string>();
  eachKeyedField(form, (field) => {
    if (field.type === 'info' && field.template !== undefined) {
      for (const variable of templateVariablesOf(field.template)) variables.add(variable);
    }
  });
  return [...variables];
}

export function renderInfoTemplate(template: string, valueOf: (variable: string) => string): string {
  let blank = false;
  const rendered = template.replace(templateVariablePattern, (_, placeholder: string) => {
    const value = alternativesOf(placeholder)
      .map(valueOf)
      .find((candidate) => candidate !== '');
    if (value === undefined) blank = true;
    return value ?? '';
  });
  return blank ? '' : rendered;
}
