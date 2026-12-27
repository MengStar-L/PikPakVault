import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MotionConfig } from 'motion/react'
import { Toaster } from 'sonner'
import '@fontsource/outfit/400.css'
import '@fontsource/outfit/500.css'
import '@fontsource/outfit/600.css'
import '@fontsource/outfit/700.css'
import './styles.css'
import './folder-picker.css'
import App from './App'
import './workspace.css'
import './library.css'
import './sections.css'
import './preferences.css'
import './operations.css'
import './scale.css'
import { applyScale, readScale } from './scale'
applyScale(readScale())

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 5000, refetchOnWindowFocus: true } } })
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><QueryClientProvider client={queryClient}><BrowserRouter><MotionConfig reducedMotion="user"><App /><Toaster position="bottom-right" richColors closeButton /></MotionConfig></BrowserRouter></QueryClientProvider></React.StrictMode>)
