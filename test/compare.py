# Independent recount with pandas / csv
import pandas as pd, json, io
R={(t['file'],t['sheet']):t for t in json.load(open('result.json'))}
bad=0;n=0
def cmp(df,t,quotedblank=False):
    global bad,n
    def ck(w,a,b):
        global bad,n
        n+=1
        if a!=b: bad+=1; print('DIFF',t['label'],w,a,b)
    ck('rows',len(df),t['rows']); ck('dups',int(df.duplicated().sum()),t['dups'])
    for (name,s),c in zip(df.items(),t['columns']):
        s=s.astype(object); isn=s.isna()|s.map(lambda v:v=='' or str(v).strip().lower()=='null'); bl=~isn&s.map(lambda v:str(v).strip()=='')
        v=s[~isn&~bl]
        ck(name+' null',int(isn.sum()),c['nulls']); ck(name+' blank',int(bl.sum()),c['blanks']); ck(name+' distinct',v.nunique(),c['distinct'])
        if len(v):
            L=v.map(len); ck(name+' len',(int(L.min()),int(L.max())),(c['minLen'],c['maxLen']))
            vc=v.value_counts(); ck(name+' top',sorted(vc.head(5).tolist()),sorted(x[1] for x in c['top']))
            for val,k in c['top']: ck(name+' topval',int(vc[val]),k)
            ck(name+' samples',list(dict.fromkeys(v))[:5],c['samples'])
            if c['type'] in('Integer','Decimal'):
                x=pd.to_numeric(v.str.replace(',',''),errors='coerce'); ck(name+' min',float(x.min()),float(c['min'])); ck(name+' max',float(x.max()),float(c['max']))
df=pd.read_csv('data/orders.csv',dtype=str,keep_default_na=False); cmp(df,R[('orders.csv','')])
d=pd.to_datetime(df.order_date,format='%d/%m/%Y'); c=R[('orders.csv','')]['columns'][4]
print(d.min().strftime('%d/%m/%Y')==c['min'], d.max().strftime('%d/%m/%Y')==c['max'])
if __import__('os').path.exists('data/big.csv'): cmp(pd.read_csv('data/big.csv',dtype=str,keep_default_na=False),R[('big.csv','')])
print(n,'checks',bad,'differences')
