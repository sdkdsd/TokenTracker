namespace TokenTrackerWin;

internal sealed record TrayStrings(string Today, string NoData, string Open, string Sync,
    string Launch, string Quit, string Loading, string Retry)
{
    public static TrayStrings For(string locale) => locale switch
    {
        NativeLocalization.ChineseLocale => new("今日", "暂无数据", "打开仪表盘", "立即刷新", "开机时启动", "退出", "正在启动本地服务…", "重试"),
        NativeLocalization.TraditionalChineseLocale => new("今日", "暫無資料", "開啟儀表板", "立即重新整理", "開機時啟動", "結束", "正在啟動本機服務…", "重試"),
        NativeLocalization.JapaneseLocale => new("今日", "データなし", "ダッシュボードを開く", "今すぐ更新", "起動時に実行", "終了", "ローカルサービスを起動中…", "再試行"),
        NativeLocalization.KoreanLocale => new("오늘", "데이터 없음", "대시보드 열기", "지금 새로 고침", "시작할 때 실행", "종료", "로컬 서비스 시작 중…", "다시 시도"),
        NativeLocalization.GermanLocale => new("Heute", "Keine Daten", "Dashboard öffnen", "Jetzt aktualisieren", "Bei Anmeldung starten", "Beenden", "Lokaler Dienst wird gestartet…", "Erneut versuchen"),
        NativeLocalization.FrenchLocale => new("Aujourd’hui", "Aucune donnée", "Ouvrir le tableau de bord", "Actualiser maintenant", "Lancer à l’ouverture de session", "Quitter", "Démarrage du service local…", "Réessayer"),
        _ => new("Today", "No data", "Open dashboard", "Refresh now", "Launch at startup", "Quit", "Starting local service…", "Retry")
    };
}
