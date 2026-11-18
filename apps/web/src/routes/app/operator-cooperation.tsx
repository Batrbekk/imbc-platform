import {useParams,useLocation}from'react-router';import{OperatorCooperationsPage}from '@/features/operator-cooperation/page';
export function Component(){const p=useParams(),l=useLocation();return <OperatorCooperationsPage profileId={p.profileId??''}staff={l.pathname.startsWith('/imbc/')} />;}
