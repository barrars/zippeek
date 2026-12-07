import React from 'react';
import ReactDOM from 'react-dom/client';
import '../styles/index.css';
import { ViewerApp } from './App';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ViewerApp />
  </React.StrictMode>,
);
