'use client';
import type { Question, SetupStep } from '@churngrid/contract';
import { createContext, useContext, useEffect, useId } from 'react';
import type { Me } from './me.ts';
import type { Organisation, Workspace } from './organisations.tsx';

/** One question of a workspace, as the API lists them. */
export interface Asked {
  id: string;
  question: Question;
  slug: string;
  /** The step of the setup guide that comes next. Null once it is finished. */
  setup: SetupStep | null;
  versions: number;
  /** The version that answers now, and how many days ahead that one looks. */
  live: { number: number; horizon: number } | null;
}

/** Where somebody is. A file of its own, because the frame around the pages uses parts that ask for it too. */
export interface Here {
  me: Me;
  organisation: Organisation;
  workspace: Workspace;
  /** The question that is open, and all of them. */
  goal: Asked;
  goals: Asked[];
  /** Opens another question on the same page, or on the one that is named. */
  openGoal: (id: string, page?: string) => void;
  /** The address of a page here. Of several questions it names the one that is open, so that a link shows the same to all. */
  to: (page: string) => string;
  /** Something on this page is not saved, or not any more. */
  hold: (what: string, unsaved: boolean) => void;
  /** After something that changes who may do what, or what is asked. */
  read: () => Promise<void>;
  /** After somebody has started a training, so that they are told on any page when it ends. */
  watch: () => void;
}
export const HereContext = createContext<Here | undefined>(undefined);
export function useHere(): Here {
  const here = useContext(HereContext);
  if (!here) throw new Error('This belongs inside a workspace');
  return here;
}
/** Asks before somebody leaves this page while something on it is not saved (FR-4). */
export function useUnsaved(unsaved: boolean): void {
  const { hold } = useHere();
  const what = useId();
  useEffect(() => {
    hold(what, unsaved);
    return () => hold(what, false);
  }, [hold, what, unsaved]);
}
