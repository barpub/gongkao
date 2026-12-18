import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { PapersZonePanel } from '../components/PapersZonePanel';

export const PapersPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  return (
    <main className="max-w-[1460px] mx-auto px-3 sm:px-6 py-5">
      <PapersZonePanel initialKeyword={searchParams.get('q') || ''} />
    </main>
  );
};
