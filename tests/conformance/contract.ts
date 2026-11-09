import { readFileSync } from 'node:fs';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { parse } from 'yaml';

// ajv-formats is CommonJS. At runtime the default import is the plugin itself, but under
// NodeNext its types describe the whole module, so the cast restores the function type.
const addFormats = addFormatsModule as unknown as typeof addFormatsModule.default;

/** A node of the parsed YAML document. */
type Node = Record<string, any>;

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options'];
const CONTRACT_URI = 'https://chantier.example/openapi.json';

/** One JSON Pointer segment, escaped for use inside a URI fragment (RFC 6901). */
const segment = (key: string) =>
  encodeURIComponent(key.replaceAll('~', '~0').replaceAll('/', '~1'));

const unescapeSegment = (key: string) =>
  decodeURIComponent(key).replaceAll('~1', '/').replaceAll('~0', '~');

/**
 * Checks HTTP responses against the OpenAPI document. It knows nothing about the
 * server's code: everything it accepts or rejects comes from the contract file.
 */
export class Contract {
  private readonly ajv = new Ajv2020({ strict: false, allErrors: true, validateSchema: false });
  private readonly validators = new Map<string, ValidateFunction>();

  constructor(private readonly spec: Node) {
    addFormats(this.ajv);
    // Registered whole, so `#/components/...` references inside it resolve.
    this.ajv.addSchema(spec, CONTRACT_URI);
  }

  static load(file: string): Contract {
    return new Contract(parse(readFileSync(file, 'utf8')) as Node);
  }

  /** Every operation as "METHOD /path", in document order. */
  operations(): string[] {
    return Object.entries(this.spec.paths ?? {}).flatMap(([path, item]) =>
      Object.keys(item as Node)
        .filter((key) => HTTP_METHODS.includes(key))
        .map((method) => `${method.toUpperCase()} ${path}`),
    );
  }

  /**
   * Returns what is wrong with one response, or an empty list when it conforms.
   * `path` is the contract's path template, such as `/v1/bookings/{bookingId}`.
   */
  check(method: string, path: string, status: number, contentType: string, body: unknown) {
    const name = `${method.toUpperCase()} ${path}`;
    const responses = this.spec.paths?.[path]?.[method]?.responses as Node | undefined;
    if (!responses) {
      return [`${name} is not in the contract`];
    }

    const key = [String(status), `${String(status)[0]}XX`, 'default'].find((k) => k in responses);
    if (!key) {
      return [`${status} is not a documented response of ${name}`];
    }

    let pointer = ['', 'paths', path, method, 'responses', key].map(segment).join('/');
    let response = responses[key] as Node;
    while (typeof response.$ref === 'string') {
      pointer = response.$ref.slice(1);
      response = this.resolve(pointer);
    }

    const content = response.content as Node | undefined;
    if (!content) {
      return [];
    }
    const mediaType = contentType.split(';')[0]!.trim().toLowerCase();
    if (!(mediaType in content)) {
      const expected = Object.keys(content).join(' or ');
      return [`${name} ${status} should be ${expected}, got ${mediaType || 'no content type'}`];
    }
    if (!content[mediaType].schema) {
      return [];
    }

    const validate = this.validator(`${pointer}/content/${segment(mediaType)}/schema`);
    if (validate(body)) {
      return [];
    }
    return (validate.errors ?? []).map(
      (error) => `${name} ${status}: ${error.instancePath || 'body'} ${error.message}`,
    );
  }

  private resolve(pointer: string): Node {
    return pointer
      .split('/')
      .slice(1)
      .reduce((node: Node, key) => node?.[unescapeSegment(key)], this.spec);
  }

  private validator(pointer: string): ValidateFunction {
    let validate = this.validators.get(pointer);
    if (!validate) {
      validate = this.ajv.compile({ $ref: `${CONTRACT_URI}#${pointer}` });
      this.validators.set(pointer, validate);
    }
    return validate;
  }
}
