/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { api } from './api.js'
import { hasModule, SECTION_MODULE } from '../../shared/modules.js'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [state, setState] = useState({ loading: true, user: null, institute: null, desktop: false, locked: null })

  const retry = useRef(null)
  const refresh = useCallback(() => {
    const load = () => api.get('/auth/me').then(
      (data) => setState({ loading: false, connecting: false, user: data.user, institute: data.institute, desktop: Boolean(data.desktop), locked: null }),
      (error) => {
        // Only "not signed in" (401/403) or a locked app ends the session. A server that is
        // restarting (redeploy) or a dropped connection keeps the user waiting and retries,
        // instead of sending a signed-in user back to the login page.
        if (error.locked || (error.status && error.status < 500)) {
          setState((s) => ({ ...s, loading: false, connecting: false, user: null, institute: null, locked: error.locked ? error.message : null }))
          return
        }
        setState((s) => ({ ...s, loading: true, connecting: true }))
        clearTimeout(retry.current)
        retry.current = setTimeout(load, 4000)
      }
    )
    return load()
  }, [])

  useEffect(() => {
    refresh()
    const onExpired = () => setState((s) => ({ ...s, user: null }))
    const onLocked = (e) => setState((s) => ({ ...s, locked: e.detail }))
    window.addEventListener('session-expired', onExpired)
    window.addEventListener('app-locked', onLocked)
    return () => {
      clearTimeout(retry.current)
      window.removeEventListener('session-expired', onExpired)
      window.removeEventListener('app-locked', onLocked)
    }
  }, [refresh])

  const login = async (loginId, password, as) => {
    await api.post('/auth/login', { loginId, password, as })
    await refresh()
  }

  const logout = async () => {
    await api.post('/auth/logout')
    setState((s) => ({ ...s, loading: false, user: null, institute: null }))
  }

  return <AuthContext.Provider value={{ ...state, login, logout, refresh }}>{children}</AuthContext.Provider>
}

export const useAuth = () => useContext(AuthContext)

// Which staff roles can open which section (admin sees everything).
export const ACCESS = {
  dashboard: ['teacher', 'accountant', 'counsellor'],
  students: ['teacher', 'accountant', 'counsellor'],
  insights: ['teacher', 'counsellor'],
  staff: [],
  batches: ['teacher', 'accountant', 'counsellor'],
  attendance: ['teacher'],
  timetable: ['teacher'],
  exams: ['teacher'],
  tests: ['teacher'],
  papers: ['teacher'],
  materials: ['teacher'],
  doubts: ['teacher'],
  fees: ['accountant'],
  leads: ['counsellor'],
  notices: ['teacher', 'accountant', 'counsellor'],
  automation: ['teacher', 'accountant', 'counsellor'],
  assistant: ['teacher', 'accountant', 'counsellor'],
  settings: [],
  lms: ['teacher'],
  assignments: ['teacher'],
  seminars: ['teacher', 'counsellor'],
  leaves: ['teacher'],
  transport: ['teacher', 'accountant'],
  transportFees: ['accountant'],
  certificates: ['teacher', 'accountant'],
  payroll: ['accountant'],
  finance: ['accountant'],
  myPayslips: ['teacher', 'accountant', 'counsellor'],
  biometric: ['accountant'],
  staffAttendance: ['accountant'],
  myAttendance: ['teacher', 'accountant', 'counsellor'],
  calendar: ['teacher', 'accountant', 'counsellor'],
  library: ['teacher'],
  resetRequests: ['teacher'],
  // Super admin only:
  admins: [],
  activity: [],
  desktopApps: [],
}
const SUPER_ONLY = ['admins', 'activity', 'desktopApps']

export const isAdmin = (user) => user?.role === 'admin' || user?.role === 'superadmin'
// A section also needs its module in the institute's plan (user.modules, null = all).
export const can = (user, section) => hasModule(user?.modules, SECTION_MODULE[section]) && (user?.role === 'superadmin'
  || (user?.role === 'admin' && !SUPER_ONLY.includes(section))
  || (ACCESS[section] || []).includes(user?.role))

// Wings (school / college / coaching) the user works in; null wings = the whole institute.
export const WINGS = ['school', 'college', 'coaching']
export const WING_LABEL = { school: 'School', college: 'College', coaching: 'Coaching' }
export const myWings = (user) => user?.wings || WINGS

export const ROLE_NAME = { superadmin: 'Super admin', admin: 'Wing admin', teacher: 'Teacher', accountant: 'Accountant', counsellor: 'Counsellor', student: 'Student', parent: 'Parent' }
