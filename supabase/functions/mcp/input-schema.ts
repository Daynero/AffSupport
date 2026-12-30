/**
 * The part of JSON Schema the tools of this server use, checked before anything is asked of the
 * database. What does not fit comes back as words an agent can act on, not as a code.
 */
export interface InputSchema {
  type: 'object' | 'array' | 'string' | 'integer' | 'number' | 'boolean';
  description?: string;
  properties?: Readonly<Record<string, InputSchema>>;
  required?: readonly string[];
  additionalProperties?: false;
  items?: InputSchema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  enum?: readonly string[];
}

const PROBLEMS_MAX = 8;

const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

function visit(schema: InputSchema, value: unknown, path: string, problems: string[]): void {
  if (problems.length >= PROBLEMS_MAX) return;
  const say = (text: string) => problems.push(`${path || 'arguments'}: ${text}`);
  switch (schema.type) {
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value))
        return void say('must be an object');
      const known = schema.properties ?? {};
      for (const key of schema.required ?? [])
        if (!own(value, key)) problems.push(`${path ? `${path}.` : ''}${key}: is required`);
      for (const [key, item] of Object.entries(value)) {
        const name = path ? `${path}.${key.slice(0, 60)}` : key.slice(0, 60);
        if (!own(known, key)) problems.push(`${name}: is not a known field`);
        else visit(known[key]!, item, name, problems);
      }
      return;
    }
    case 'array': {
      if (!Array.isArray(value)) return void say('must be a list');
      if (value.length < (schema.minItems ?? 0))
        return void say(`needs at least ${schema.minItems}`);
      if (value.length > (schema.maxItems ?? Infinity))
        return void say(`takes at most ${schema.maxItems}`);
      value.forEach((item, index) => visit(schema.items!, item, `${path}[${index}]`, problems));
      return;
    }
    case 'string': {
      if (typeof value !== 'string') return void say('must be text');
      if (value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? 10_000))
        return void say(
          `must be ${schema.minLength ?? 0} to ${schema.maxLength ?? 10_000} characters long`
        );
      if (schema.enum && !schema.enum.includes(value))
        return void say(`must be one of ${schema.enum.join(', ')}`);
      if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value))
        return void say(`must look like ${schema.pattern}`);
      return;
    }
    case 'boolean':
      if (typeof value !== 'boolean') say('must be true or false');
      return;
    default: {
      if (typeof value !== 'number' || !Number.isFinite(value)) return void say('must be a number');
      if (schema.type === 'integer' && !Number.isSafeInteger(value))
        return void say('must be a whole number');
      if (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))
        say(`must be from ${schema.minimum ?? 'any'} to ${schema.maximum ?? 'any'}`);
    }
  }
}

/** What is wrong with the arguments, or an empty list. */
export function inputProblems(schema: InputSchema, value: unknown): string[] {
  const problems: string[] = [];
  visit(schema, value, '', problems);
  return problems.slice(0, PROBLEMS_MAX);
}
