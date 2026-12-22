import { trace } from '@opentelemetry/api';

export const solviaTracer = trace.getTracer('solvia-core');
