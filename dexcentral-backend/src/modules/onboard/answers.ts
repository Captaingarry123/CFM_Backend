/** Pieces the forms on board share when they check what was typed. */
import { z } from 'zod';
import { parse, uuid } from '../../shared/validation.js';
import { fileRefs } from '../files/files.service.js';

export const line = (max = 200) => z.string().trim().min(1, 'Please complete this field').max(max);
export const words = (max = 4000) => z.string().trim().min(2, 'Please complete this field').max(max);
export const optionalWords = (max = 4000) => z.string().trim().max(max).default('');
export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Give a date').refine((d) => !Number.isNaN(Date.parse(d)), 'Give a date');
/** A form sends an empty field as ''. */
export const optional = <S extends z.ZodTypeAny>(schema: S) => z.preprocess((v) => (v === '' || v === null ? undefined : v), schema.optional());
/** Number fields arrive as text. An empty one is missing, not zero. */
export const number = (min = 0, max = 100_000) =>
  z.preprocess((v) => (typeof v === 'string' ? (v.trim() === '' ? undefined : Number(v)) : v), z.number({ message: 'Give a number' }).min(min).max(max));
export const amount = z.preprocess((v) => (typeof v === 'string' ? (v.trim() === '' ? undefined : Number(v)) : v),
  z.number({ message: 'Enter a quantity' }).positive('Enter a quantity').max(100_000).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Use at most two decimals'));
export const yesNo = z.enum(['Yes', 'No']);
export const person = uuid;
/** Every point of a checklist must be ticked. */
export const allTicked = (points: number) => z.array(z.string().max(300)).min(points, 'All checks are required').max(points);
export const files = fileRefs.default([]);

export const read = <S extends z.ZodRawShape>(shape: S, values: unknown) => parse(z.object(shape), values);
