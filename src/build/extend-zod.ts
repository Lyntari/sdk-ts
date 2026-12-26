/**
 * Adds `.openapi()` to Zod, for the OpenAPI generator only.
 *
 * Zod 4 gives a schema its methods when the schema is created, so this must
 * run before any schema module loads. Import it above the schemas.
 */

import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

extendZodWithOpenApi(z);
