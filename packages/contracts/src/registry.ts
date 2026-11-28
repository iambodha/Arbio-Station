import { z } from 'zod';

/**
 * Every schema that appears in `docs/api/openapi.yaml` under `components.schemas` is registered
 * here under its component name. Rule (checked by test/openapi.test.ts): component `Foo` is the
 * exported Zod constant `FooSchema`, and nothing else is a component.
 *
 * Descriptions come from `.describe()` (Zod's global registry); ids come from this registry.
 */
export const componentRegistry = z.registry<{ readonly id: string }>();

const byId = new Map<string, z.ZodType>();

/** Registers `schema` as OpenAPI component `id` and returns it. Export it as `${id}Schema`. */
export const component = <T extends z.ZodType>(id: string, schema: T, description?: string): T => {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(id)) throw new Error(`component id must be PascalCase: ${id}`);
  if (byId.has(id)) throw new Error(`duplicate component id: ${id}`);
  const described = description === undefined ? schema : (schema.describe(description) as T);
  componentRegistry.add(described, { id });
  byId.set(id, described);
  return described;
};

/** All registered components, by component name (registration order). */
export const registeredComponents = (): ReadonlyMap<string, z.ZodType> => byId;
