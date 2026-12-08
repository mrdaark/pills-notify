import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {App} from './App.js';
import './styles.css';

if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'}).catch(()=>{/* Settings describe unavailable registration. */});
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
