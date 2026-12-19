import express, { type RequestHandler } from 'express';
import { GraphQLError, Kind, parse, type SelectionSetNode, type ValidationRule } from 'graphql';
import { createYoga, type Plugin } from 'graphql-yoga';
import { requireApiToken } from '../api';
import { logger } from '../lib/logger';
import { createApiRateLimiter } from '../lib/rateLimit';
import { createContext, schema } from './schema';

const queryBudget: ValidationRule = (context) => ({
  OperationDefinition(operation) {
    let remainingSelections = 200;
    let remainingRootFields = 10;

    // Count expanded selections so fragments and aliases cannot hide repeated work.
    function withinBudget(set: SelectionSetNode, depth: number): boolean {
      if (depth > 12) return false;
      for (const selection of set.selections) {
        if (--remainingSelections < 0) return false;
        if (selection.kind === Kind.FIELD) {
          if (depth === 1 && --remainingRootFields < 0) return false;
          if (selection.selectionSet && !withinBudget(selection.selectionSet, depth + 1)) {
            return false;
          }
        } else {
          const nested = selection.kind === Kind.INLINE_FRAGMENT
            ? selection.selectionSet
            : context.getFragment(selection.name.value)?.selectionSet;
          if (nested && !withinBudget(nested, depth)) return false;
        }
      }
      return true;
    }

    if (!withinBudget(operation.selectionSet, 1)) {
      context.reportError(new GraphQLError('GraphQL query exceeds the selection budget'));
    }
    return false;
  },
});

const boundQueries: Plugin = {
  onParse({ setParseFn }) {
    setParseFn((source, options) => parse(source, { ...options, maxTokens: 1000 }));
  },
  onValidate({ addValidationRule }) {
    addValidationRule(queryBudget);
  },
};

export function createGraphQLRouter(limiter = createApiRateLimiter()): express.Router {
  const router = express.Router();
  const readJson = express.json({ limit: '100kb' });
  const yoga = createYoga({
    schema,
    context: createContext,
    graphqlEndpoint: '/graphql',
    graphiql: false,
    cors: false,
    batching: false,
    logging: {
      debug() {},
      info() {},
      warn: (...details) => logger.warn('GraphQL warning', { details }),
      error: (...details) => logger.error('GraphQL request failed', { details }),
    },
    plugins: [boundQueries],
  });

  const parsePost: RequestHandler = (req, res, next) => {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST').status(405).json({ error: 'Method not allowed' });
    } else if (!req.is('application/json')) {
      res.status(415).json({ error: 'Content-Type must be application/json' });
    } else {
      readJson(req, res, (error?: { status?: number }) => {
        if (error) {
          const status = error.status ?? 400;
          res.status(status).json({ error: status === 413 ? 'Request body too large' : 'Invalid request body' });
        } else {
          next();
        }
      });
    }
  };
  router.use(limiter, requireApiToken);
  router.all('/', parsePost, yoga);
  return router;
}
