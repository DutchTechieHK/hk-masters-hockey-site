import { useEffect } from "react";
import { Switch, Route, Router as WouterRouter, useLocation } from "wouter";
import Layout from "./components/Layout";
import Home from "./pages/Home";
import About from "./pages/About";
import Teams from "./pages/Teams";
import Events from "./pages/Events";
import Rotterdam2026 from "./pages/Rotterdam2026";
import Schedule from "./pages/Schedule";
import Journal from "./pages/Journal";
import JournalArticle from "./pages/JournalArticle";
import News from "./pages/News";
import NewsArticle from "./pages/NewsArticle";
import Media from "./pages/Media";
import Sponsors from "./pages/Sponsors";
import Support from "./pages/Support";
import Contact from "./pages/Contact";
import SubmissionStatus from "./pages/SubmissionStatus";
import MyDetails from "./pages/MyDetails";
import Privacy from "./pages/Privacy";
import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import MySchedule from "./pages/MySchedule";
import MyFees from "./pages/MyFees";
import Announcements from "./pages/Announcements";
import MyDocuments from "./pages/MyDocuments";
import Auction from "./pages/Auction";
import GetTheApp from "./pages/GetTheApp";
import Poll from "./pages/Poll";
import Register from "./pages/Register";

function ScrollToTop() {
  const [location] = useLocation();
  useEffect(() => {
    const hash = window.location.hash;
    if (hash) {
      // Give the page a moment to render before scrolling to the anchor
      setTimeout(() => {
        const el = document.getElementById(hash.slice(1));
        if (el) {
          const header = document.querySelector("header");
          const offset = header ? header.offsetHeight + 16 : 80;
          const top = el.getBoundingClientRect().top + window.scrollY - offset;
          window.scrollTo({ top, behavior: "smooth" });
          return;
        }
        window.scrollTo(0, 0);
      }, 50);
    } else {
      window.scrollTo(0, 0);
    }
  }, [location]);
  return null;
}

function Router() {
  return (
    <Layout>
      <ScrollToTop />
      <Switch>
        <Route path="/" component={Home} />
        <Route path="/preview/standard" component={Home} />
        <Route path="/preview/standard/teams" component={Teams} />
        <Route path="/about" component={About} />
        <Route path="/teams" component={Teams} />
        <Route path="/events" component={Events} />
        <Route path="/rotterdam-2026" component={Rotterdam2026} />
        <Route path="/fixtures" component={Schedule} />
        <Route path="/journal/:slug" component={JournalArticle} />
        <Route path="/journal" component={Journal} />
        <Route path="/news/:slug" component={NewsArticle} />
        <Route path="/news" component={News} />
        <Route path="/media" component={Media} />
        <Route path="/sponsors" component={Sponsors} />
        <Route path="/support" component={Support} />
        <Route path="/contact" component={Contact} />
        <Route path="/my-submission" component={SubmissionStatus} />
        <Route path="/my-details/:token" component={MyDetails} />
        <Route path="/login" component={Login} />
        <Route path="/dashboard" component={Dashboard} />
        <Route path="/schedule" component={MySchedule} />
        <Route path="/fees" component={MyFees} />
        <Route path="/announcements" component={Announcements} />
        <Route path="/documents" component={MyDocuments} />
        <Route path="/travel">{() => { window.location.replace(import.meta.env.BASE_URL + "dashboard"); return null; }}</Route>
        <Route path="/supporters">{() => { window.location.replace(import.meta.env.BASE_URL + "dashboard"); return null; }}</Route>
        <Route path="/auction" component={Auction} />
        <Route path="/get-the-app" component={GetTheApp} />
        <Route path="/polls/:pollId" component={Poll} />
        <Route path="/my-schedule">{() => { window.location.replace(import.meta.env.BASE_URL + "schedule"); return null; }}</Route>
        <Route path="/admin">{() => { window.location.replace("/admin/"); return null; }}</Route>
        <Route path="/privacy" component={Privacy} />
        {/* Not linked from the menu yet: tested next to the Notion form first. */}
        <Route path="/register" component={Register} />
        <Route>
          <div className="min-h-screen flex items-center justify-center">
            <div className="text-center">
              <h1 className="text-4xl font-bold text-gray-900 mb-4">404</h1>
              <p className="text-gray-600">Page not found</p>
              <a href={import.meta.env.BASE_URL} className="mt-4 inline-block text-green-700 hover:text-green-900 underline">Go Home</a>
            </div>
          </div>
        </Route>
      </Switch>
    </Layout>
  );
}

function App() {
  return (
    <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
      <Router />
    </WouterRouter>
  );
}

export default App;
