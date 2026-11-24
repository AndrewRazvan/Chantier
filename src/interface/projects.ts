import { Router } from 'express';
import type { ProjectService } from '../domain/project-service.js';
import type { RateLimiter } from '../domain/rate-limiter.js';
import type { TokenService } from '../domain/token-service.js';
import { getCaller, requireAuth } from './auth.js';
import { rateLimit } from './rate-limit.js';

/** Project routes. Roles, ownership and validation live in the service; this only translates HTTP. */
export function projectRoutes(
  service: ProjectService,
  tokens: TokenService,
  limiter: Pick<RateLimiter, 'take'>,
): Router {
  const router = Router();
  const authenticated = requireAuth(tokens);

  router.get('/projects', authenticated, async (_req, res) => {
    res.json({ projects: await service.list(getCaller(res)) });
  });

  // 202, not 201: the project exists, but its plan is still being generated.
  router.post('/projects', authenticated, rateLimit(limiter, 'create_project'), async (req, res) => {
    const project = await service.create(getCaller(res), req.body);
    res.status(202).location(`/v1/projects/${project.id}`).json(project);
  });

  router.get('/projects/:projectId', authenticated, async (req, res) => {
    res.json(await service.find(getCaller(res), req.params.projectId));
  });

  return router;
}
