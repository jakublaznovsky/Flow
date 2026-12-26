import { useEffect } from 'react'
import { findTask } from '../../model/tasks'
import type { Task } from '../../model/types'
import { useMobile } from './mobileContext'

/** The task a sheet is about; once it is gone (deleted on another device) the sheet closes. */
export function useSheetTask(ref: string): Task | undefined {
  const { flow, closeSheet } = useMobile()
  const task = findTask(flow.data, ref)?.task
  const gone = !task
  useEffect(() => { if (gone) closeSheet() }, [gone])
  return task
}
