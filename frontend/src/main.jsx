import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import {HashRouter} from 'react-router-dom';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
const queryClient=new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});
import './styles/index.css';

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
createRoot(document.getElementById('root')).render(<QueryClientProvider client={queryClient}><HashRouter><App /></HashRouter></QueryClientProvider>);
