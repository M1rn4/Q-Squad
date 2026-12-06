import Head from 'next/head';
import { useEffect } from 'react';
import Header from '../components/Header';
import Intro from '../components/Intro';
import AgentProfile from '../components/AgentProfile';
import Purchase from '../components/Purchase';
import SignIn from '../components/SignIn';
import AccountKeys from '../components/AccountKeys';
import ConnectAgent from '../components/ConnectAgent';
import ScanBox from '../components/ScanBox';
import Analyses from '../components/Analyses';
import Results from '../components/Results';
import AccountSecurity from '../components/AccountSecurity';
import ConnectedAgents from '../components/ConnectedAgents';
import Wallets from '../components/Wallets';

export default function Home() {
  useEffect(() => {
    import('../site/app.mjs');
  }, []);

  return (
    <>
      <Head>
        <title>Q-Squad</title>
        <meta name="description" content="Before Q-day, call the Q-Squad." />
      </Head>
      <Header />
      <main>
        <Intro />
        <AgentProfile />
        <Purchase />
        <SignIn />
        <AccountKeys />
        <div id="workspace" hidden>
          <ConnectAgent />
          <ScanBox />
          <Analyses />
          <Results />
          <Wallets />
          <AccountSecurity />
          <ConnectedAgents />
        </div>
        <footer>Ed25519 + SLH-DSA-SHA2-128s · No hardware attestation · “Not observed” does not mean “safe”.</footer>
      </main>
    </>
  );
}
